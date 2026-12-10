import type { Locator, Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test, type World } from "./support/test";

// A panel shown alone ("Ansehen", board Panels, frame 7; owner decision 2026-12-10): one row
// with the way back and the panel's title on the left, the dashboard's time range, refresh,
// "Bearbeiten" and the panel's menu on the right. The panel fills the window below it. Leaving
// puts the page back where it stood, the focus on that panel.

const FIRST = "Umsatz";
const SECOND = "Bestellungen";

async function seed(world: World): Promise<{ id: string; title: string }> {
  const owner = await Api.owner();
  const title = unique("Einzelansicht");
  try {
    const panel = (id: string, name: string, y: number) => ({
      id,
      type: "timeseries",
      title: name,
      grid: { x: 0, y, w: 24, h: 12 },
      targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
    });
    const id = await owner.createDashboard({
      schemaVersion: 1,
      title,
      timeRange: { from: "now-6h", to: "now" },
      variables: [],
      // The second panel lies below the window, so leaving its view has a place to keep.
      panels: [panel("p1", FIRST, 0), panel("p2", SECOND, 12)],
    });
    return { id, title };
  } finally {
    await owner.dispose();
  }
}

const rowOf = (page: Page): Locator => page.locator(".dash-toolbar--panel");

/** The vertical middle of a box. */
async function middle(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not visible");
  return box.y + box.height / 2;
}

/** Nothing on the page is wider than the window. */
async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.getElementById("main");
    const root = document.documentElement;
    return Math.max(
      root.scrollWidth - root.clientWidth,
      main === null ? 0 : main.scrollWidth - main.clientWidth,
    );
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("a panel shown alone", () => {
  test.describe("at 1280 px", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("shows one row, fills the window and leaves back to the same place", {
      tag: "@smoke",
    }, async ({ page, world }) => {
      const dashboard = await seed(world);
      await signInOwner(page, "en");
      await page.goto(`/dashboards/${dashboard.id}`);
      const second = page.getByRole("article", { name: SECOND, exact: true });
      await second.scrollIntoViewIfNeeded();
      const scrolled = await page.evaluate(() => document.getElementById("main")?.scrollTop ?? 0);
      expect(scrolled).toBeGreaterThan(0);
      // From the keyboard: the menu button shows on hover or focus.
      await second
        .getByRole("button", { name: t("dashboards.panel.menuNamed", { title: SECOND }) })
        .focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("menuitem", { name: t("dashboardTools.view.panelNamed", { title: SECOND }) })
        .click();
      await expect(page).toHaveURL(/viewPanel=p2/);

      const row = rowOf(page);
      const back = row.getByRole("button", {
        name: t("dashboardTools.view.backTo", { title: dashboard.title }),
      });
      const heading = row.getByRole("heading", { level: 1, name: SECOND, exact: true });
      const range = row.getByRole("button", { name: /^Time range/ });
      const edit = row.getByRole("button", {
        name: t("dashboards.panel.editNamed", { title: SECOND }),
      });
      const menu = row.getByRole("button", {
        name: t("dashboards.panel.menuNamed", { title: SECOND }),
      });
      for (const part of [back, heading, range, edit, menu]) {
        await expect(part).toBeVisible();
      }
      // One row: everything on the same line.
      const line = await middle(back);
      for (const part of [heading, range, edit, menu]) {
        expect(Math.abs((await middle(part)) - line)).toBeLessThanOrEqual(2);
      }
      // The dashboard's Share, "View" and Edit give way.
      await expect(page.getByRole("button", { name: t("toolbar.shareButton") })).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: t("dashboards.edit"), exact: true }),
      ).toHaveCount(0);
      // The trail names the dashboard and the panel.
      const trail = page.getByRole("navigation", { name: t("shell.breadcrumbs") });
      await expect(trail.getByRole("link", { name: dashboard.title })).toBeVisible();
      await expect(trail.getByText(SECOND, { exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      // The panel fills the window down to the page's bottom padding, with no page scroll.
      const card = page.getByRole("article", { name: SECOND, exact: true });
      const box = await card.boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(800 - 64);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(800);
      expect(box?.width ?? 0).toBeGreaterThan(1280 - 400);
      await expectNoSidewaysScroll(page);

      await page.keyboard.press("Escape");
      await expect(page).not.toHaveURL(/viewPanel=/);
      await expect(
        second.getByRole("button", { name: t("dashboards.panel.menuNamed", { title: SECOND }) }),
      ).toBeFocused();
      const after = await page.evaluate(() => document.getElementById("main")?.scrollTop ?? 0);
      expect(Math.abs(after - scrolled)).toBeLessThanOrEqual(2);
    });
  });

  test.describe("at 360 px", () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test("names the panel in the top bar; the row holds the way back, the range and the menu", async ({
      page,
      world,
    }) => {
      const dashboard = await seed(world);
      await signInOwner(page, "en");
      await page.goto(`/dashboards/${dashboard.id}?viewPanel=p1`);
      const trail = page.getByRole("navigation", { name: t("shell.breadcrumbs") });
      await expect(trail.getByText(FIRST, { exact: true })).toBeVisible();
      const row = rowOf(page);
      const back = row.getByRole("button", {
        name: t("dashboardTools.view.backTo", { title: dashboard.title }),
      });
      const range = row.getByRole("button", { name: /^Time range/ });
      const menu = row.getByRole("button", {
        name: t("dashboards.panel.menuNamed", { title: FIRST }),
      });
      for (const part of [back, range, menu]) {
        await expect(part).toBeVisible();
      }
      const line = await middle(back);
      for (const part of [range, menu]) {
        expect(Math.abs((await middle(part)) - line)).toBeLessThanOrEqual(2);
      }
      // All of it inside the window, nothing cut off at its right edge.
      for (const part of [back, range, menu]) {
        const box = await part.boundingBox();
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(360);
      }
      // "Bearbeiten" is in the menu on a phone.
      await expect(
        row.getByRole("button", { name: t("dashboards.panel.editNamed", { title: FIRST }) }),
      ).toBeHidden();
      await expectNoSidewaysScroll(page);

      await back.click();
      await expect(page).not.toHaveURL(/viewPanel=/);
      await expect(
        page
          .getByRole("article", { name: FIRST, exact: true })
          .getByRole("button", { name: t("dashboards.panel.menuNamed", { title: FIRST }) }),
      ).toBeFocused();
    });
  });
});
