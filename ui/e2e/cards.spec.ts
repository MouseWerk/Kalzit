import type { Page } from "@playwright/test";
import { expect, signInOwner, test } from "./support/test";

/**
 * Cards (components/Card.tsx) keep their rows inside: a row with long text or a wide control
 * wraps within the card instead of making the card's column wider than the card, which ran the
 * settings texts into the card's right border on a phone.
 */

/**
 * Settings sections whose cards hold long texts, selects, switches and list fields, each with
 * what shows once its settings have loaded (the cards come after the section's own query).
 */
const SECTIONS: Record<string, string> = {
  general: ".card .settings-row",
  datasources: ".card .settings-list",
  "org-reports": ".card .settings-list",
  reports: ".card .settings-row",
  "account-security": ".card .list__row",
};

/** Cards whose content is wider than the card itself, with the overflow in pixels. */
function overflowingCards(page: Page) {
  return page
    .locator(".card")
    .evaluateAll((cards) =>
      cards
        .map((card, index) => ({ index, overflow: card.scrollWidth - card.clientWidth }))
        .filter((card) => card.overflow > 1),
    );
}

for (const width of [360, 1280]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    for (const [section, loaded] of Object.entries(SECTIONS)) {
      test(`the cards of settings: ${section} keep their rows inside`, async ({ page }) => {
        await signInOwner(page);
        await page.goto(`/settings/${section}`);
        await expect(page.locator("#settings-section-title")).toBeVisible();
        await expect(page.locator(loaded).first()).toBeVisible();
        await expect(page.locator(".shell__main .loading")).toHaveCount(0);
        expect(await overflowingCards(page)).toEqual([]);
      });
    }
  });
}
