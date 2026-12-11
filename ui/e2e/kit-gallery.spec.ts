import type { Browser } from "@playwright/test";
import { baseUrl } from "./support/api";
import { seriousViolations } from "./support/axe";
import { expect, test } from "./support/test";
import { GALLERY_PATH, STEPS } from "./visual/kitGallery";

/**
 * The kit gallery (ui/src/kitGallery, board KitCss087 frame 13) has no serious accessibility
 * violation: every component of the kit at rest and every state it opens (a popover, a drawer, a
 * dialog, a menu, a toast, the select's list), in both themes and on a phone. The page is part of
 * the e2e build only (KALZIT_KIT_GALLERY=1, scripts/kit-gallery.mjs); a release build has none.
 */

const VARIANTS = [
  { colorScheme: "light", width: 1280, height: 800 },
  { colorScheme: "dark", width: 1280, height: 800 },
  { colorScheme: "light", width: 360, height: 780 },
] as const;

for (const variant of VARIANTS) {
  test.describe(`${variant.colorScheme} theme, ${variant.width} px`, () => {
    async function open(browser: Browser) {
      const context = await browser.newContext({
        baseURL: baseUrl(),
        locale: "en-US",
        colorScheme: variant.colorScheme,
        viewport: { width: variant.width, height: variant.height },
      });
      const page = await context.newPage();
      await page.goto(GALLERY_PATH);
      await expect(page.getByRole("heading", { name: "Kit gallery", level: 1 })).toBeVisible();
      return { context, page };
    }

    test("at rest: no serious accessibility violations", async ({ browser }) => {
      const { context, page } = await open(browser);
      // The kit's texts from the areas' chunks are there, not their keys.
      await expect(page.getByText("Page 1 of 9", { exact: true })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await context.close();
    });

    for (const step of STEPS.filter((candidate) => candidate.name.includes("open"))) {
      test(`${step.group} ${step.name}: no serious accessibility violations`, async ({
        browser,
      }) => {
        const { context, page } = await open(browser);
        await step.run(page);
        expect(await seriousViolations(page)).toEqual([]);
        await context.close();
      });
    }
  });
}
