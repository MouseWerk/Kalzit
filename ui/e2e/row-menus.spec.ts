import type { Locator, Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test, type World } from "./support/test";

// The menus of rows and lists (board ContextMenus086, frames 4 and 6): a dashboard's row header
// and a row of the dashboards list open the kit's menu on a right click, a long press, Shift+F10
// and the menu key, for the row under the pointer, with the same entries as its "…".

/** A dashboard with two rows, the first collapsed, each with one panel. */
async function seedRows(world: World): Promise<{ id: string; title: string }> {
  const title = unique("Zeilenmenü");
  const owner = await Api.owner();
  const panel = (id: string, name: string, rowId: string, y: number) => ({
    id,
    type: "timeseries",
    title: name,
    rowId,
    grid: { x: 0, y, w: 12, h: 6 },
    targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
  });
  try {
    const id = await owner.createDashboard({
      schemaVersion: 1,
      title,
      timeRange: { from: "now-6h", to: "now" },
      variables: [],
      rows: [
        { id: "r1", title: "Details", collapsed: true },
        { id: "r2", title: "Kosten", collapsed: false },
      ],
      panels: [panel("p1", "Bestellungen", "r1", 0), panel("p2", "Ausgaben", "r2", 6)],
    });
    return { id, title };
  } finally {
    await owner.dispose();
  }
}

/** The context menu of a thing, by its name ("Kosten, Row · 1 panels"). */
function contextMenu(page: Page, name: string): Locator {
  return page.getByRole("menu", { name: new RegExp(`^${name}, `) });
}

/** A finger resting on the middle of an element for `ms`, through the browser's touch input. */
async function longPress(page: Page, target: Locator, ms = 700): Promise<void> {
  const box = await target.boundingBox();
  const at = { x: (box?.x ?? 0) + 10, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await page.waitForTimeout(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.describe("a dashboard row's menu", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a right click offers opening and closing; Shift+F10 and the menu key reach it", {
    tag: "@smoke",
  }, async ({ page, world }) => {
    const { id } = await seedRows(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${id}`);
    // A closed row's header names its panel count as well ("Details Panels: 1").
    const details = page.getByRole("region", { name: "Details" }).getByRole("button").first();
    await expect(details).toBeVisible();
    await expect(page.getByRole("article", { name: "Bestellungen", exact: true })).toHaveCount(0);

    await details.click({ button: "right" });
    const menu = contextMenu(page, "Details");
    await expect(menu).toHaveAccessibleName(`Details, ${t("contextMenu.kind.row", { count: 1 })}`);
    await expect(
      menu.getByRole("menuitem", { name: t("dashboardTools.rows.expand"), exact: true }),
    ).toBeFocused();
    await menu.getByRole("menuitem", { name: t("dashboardTools.rows.expandAll") }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("article", { name: "Bestellungen", exact: true })).toBeVisible();

    // Shift+F10 on the header: every row is open now, so "Expand all rows" is greyed.
    await details.focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu).toHaveAttribute("data-via", "keyboard");
    await expect(
      menu.getByRole("menuitem", { name: t("dashboardTools.rows.expandAll") }),
    ).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(details).toBeFocused();

    // The menu key, then Enter on the first entry, closes the row again.
    await page.keyboard.press("ContextMenu");
    await expect(menu).toHaveAttribute("data-via", "keyboard");
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("article", { name: "Bestellungen", exact: true })).toHaveCount(0);
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });

    test("a long press on the row's header opens its menu", async ({ page, world }) => {
      const { id } = await seedRows(world);
      await signInOwner(page, "en");
      await page.goto(`/dashboards/${id}`);
      const costs = page.getByRole("button", { name: "Kosten", exact: true });
      await expect(costs).toBeVisible();
      await longPress(page, costs);
      const menu = contextMenu(page, "Kosten");
      await expect(menu).toHaveAttribute("data-via", "touch");
      await menu
        .getByRole("menuitem", { name: t("dashboardTools.rows.collapse"), exact: true })
        .click();
      await expect(page.getByRole("article", { name: "Ausgaben", exact: true })).toHaveCount(0);
    });
  });
});

test.describe("a row of the dashboards list", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const dashboardMenu = (page: Page, title: string) =>
    page.getByRole("menu", {
      name: `${title}, ${t("contextMenu.kind.dashboard", { folder: t("dashboards.folders.none") })}`,
    });

  test("a right click opens the row's menu, the same as its …, for that row alone", {
    tag: "@smoke",
  }, async ({ page, world }) => {
    const { id, title } = await seedRows(world);
    await signInOwner(page, "en");
    await page.goto("/dashboards");
    const link = page.getByRole("link", { name: title, exact: true });
    await expect(link).toBeVisible();
    const row = page.locator("[data-menu-row]").filter({ has: link });

    await link.click({ button: "right" });
    const menu = dashboardMenu(page, title);
    await expect(menu).toBeVisible();
    // The row keeps its hover tint while its menu is open.
    await expect(row).toHaveAttribute("data-menu-open", "");
    const fromMenu = await menu.locator('[role^="menuitem"]').allTextContents();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(row).not.toHaveAttribute("data-menu-open", "");

    // The "…" holds the same entries.
    await row.getByRole("button", { name: t("dashboards.panel.actionsFor", { title }) }).click();
    const fromMore = await page.getByRole("menu").locator('[role^="menuitem"]').allTextContents();
    expect(fromMore.map((label) => label.trim())).toEqual(fromMenu.map((label) => label.trim()));
    await page.keyboard.press("Escape");

    // Shift+F10 and the menu key on the row's link; Open leads to the dashboard.
    await link.focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu).toHaveAttribute("data-via", "keyboard");
    await page.keyboard.press("Escape");
    await expect(link).toBeFocused();
    await page.keyboard.press("ContextMenu");
    await expect(menu).toHaveAttribute("data-via", "keyboard");
    await menu
      .getByRole("menuitem", { name: t("dashboards.panel.group.open"), exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`));
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });

    test("a long press on a row opens its menu", async ({ page, world }) => {
      const { title } = await seedRows(world);
      await signInOwner(page, "en");
      await page.goto("/dashboards");
      const link = page.getByRole("link", { name: title, exact: true });
      await expect(link).toBeVisible();
      await longPress(page, link);
      await expect(dashboardMenu(page, title)).toHaveAttribute("data-via", "touch");
    });
  });
});
