import type { Page } from "@playwright/test";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, signInOwner, test } from "./support/test";

/**
 * The time range picker stays inside the window at every width, on a dashboard and in Explore,
 * in both themes: its button sits near the left edge there at 1024 and 1440, where a popover
 * with its right edge on the button's would reach past the window's left edge (UT-1).
 */

const VIEWPORTS = [
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 360, height: 740 },
  { width: 3440, height: 1440 },
];

/** Opens the picker at each width and checks it lies in the window with its search usable. */
async function checkWidths(page: Page) {
  const button = page.locator(".time-picker__button").first();
  const dialog = page.getByRole("dialog", { name: t("dashboards.time.title") });
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await expect(button).toBeVisible();
    await button.click();
    await expect(dialog).toBeVisible();
    const box = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      };
    });
    const at = `at ${viewport.width} px: ${JSON.stringify(box)}`;
    expect(box.left, at).toBeGreaterThanOrEqual(0);
    expect(box.top, at).toBeGreaterThanOrEqual(0);
    expect(box.right, at).toBeLessThanOrEqual(box.width);
    expect(box.bottom, at).toBeLessThanOrEqual(box.height);
    const search = dialog.getByRole("searchbox", { name: t("toolbar.time.search") });
    await expect(search).toBeInViewport({ ratio: 1 });
    await search.focus();
    await expect(search).toBeFocused();
    await search.fill("7");
    await expect(dialog.locator(".time-picker__preset").first()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("the time range picker stays inside the window on a dashboard", async ({
      page,
      world,
    }) => {
      await signInOwner(page);
      await page.goto(`/dashboards/${world.dashboardId}`);
      await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
      await checkWidths(page);
    });

    test("the time range picker stays inside the window in Explore", async ({ page, world }) => {
      await signInOwner(page);
      await page.goto("/explore");
      await selectOption(page.getByLabel(t("explore.datasource")), { label: world.sourceName });
      await checkWidths(page);
    });
  });
}
