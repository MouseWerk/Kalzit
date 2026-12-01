import type { Page } from "@playwright/test";
import { type Language, t } from "./support/i18n";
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
async function checkWidths(page: Page, language: Language) {
  const button = page.locator(".time-picker__button").first();
  const dialog = page.getByRole("dialog", { name: t("dashboards.time.title", {}, language) });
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
    const search = dialog.getByRole("searchbox", { name: t("toolbar.time.search", {}, language) });
    await expect(search).toBeInViewport({ ratio: 1 });
    await search.focus();
    await expect(search).toBeFocused();
    await search.fill("7");
    await expect(dialog.locator(".time-picker__preset").first()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
}

/** The open picker's box, its button's top and bottom, and the window's size. */
function measure(page: Page) {
  return page.evaluate(async () => {
    // After two frames: the picker's placement follows its button within them.
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    const rect = document.querySelector(".time-picker")?.getBoundingClientRect();
    const anchor = document.querySelector(".time-picker__button")?.getBoundingClientRect();
    return {
      top: rect?.top ?? Number.NaN,
      bottom: rect?.bottom ?? Number.NaN,
      left: rect?.left ?? Number.NaN,
      right: rect?.right ?? Number.NaN,
      buttonTop: anchor?.top ?? Number.NaN,
      buttonBottom: anchor?.bottom ?? Number.NaN,
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    };
  });
}

/**
 * The window gets lower while the picker is open (a phone's soft keyboard, a docked console):
 * it stays open and is placed again, inside the window and not over its button.
 */
async function checkHeightChange(page: Page, language: Language) {
  await page.setViewportSize({ width: 1024, height: 768 });
  const button = page.locator(".time-picker__button").first();
  const dialog = page.getByRole("dialog", { name: t("dashboards.time.title", {}, language) });
  await button.click();
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 200 });
  await expect(dialog).toBeVisible();
  // The page settles after the resize (the dashboard's header gets compact and moves the
  // button up); the picker follows within two frames. Settled: two samples in a row alike, and
  // the picker in the window, beside its button.
  let previous = "";
  let settled: Awaited<ReturnType<typeof measure>> | null = null;
  await expect
    .poll(
      async () => {
        const now = await measure(page);
        const same = JSON.stringify(now) === previous;
        previous = JSON.stringify(now);
        const fits =
          now.top >= 0 &&
          now.bottom <= now.height &&
          now.left >= 0 &&
          now.right <= now.width &&
          (now.bottom <= now.buttonTop || now.top >= now.buttonBottom);
        settled = same && fits ? now : null;
        return settled === null ? `not settled: ${previous}` : "settled";
      },
      { message: "the picker settles inside the window, beside its button" },
    )
    .toBe("settled");
  const boxes = settled ?? (await measure(page));
  const at = `open, 1024x768 to 1024x200: ${JSON.stringify(boxes)}`;
  test.info().annotations.push({ type: "768 to 200", description: JSON.stringify(boxes) });
  expect(boxes.top, at).toBeGreaterThanOrEqual(0);
  expect(boxes.bottom, at).toBeLessThanOrEqual(boxes.height);
  expect(boxes.left, at).toBeGreaterThanOrEqual(0);
  expect(boxes.right, at).toBeLessThanOrEqual(boxes.width);
  // Beside its button vertically, never over it.
  expect(
    boxes.bottom <= boxes.buttonTop || boxes.top >= boxes.buttonBottom,
    `${at}: not over its button`,
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

/**
 * A window so low that the room above the button is larger than below it: the picker opens
 * above the button, inside the window, never over the button, and its search stays usable.
 */
async function checkShortWindow(page: Page, language: Language) {
  await page.setViewportSize({ width: 1024, height: 200 });
  const button = page.locator(".time-picker__button").first();
  const dialog = page.getByRole("dialog", { name: t("dashboards.time.title", {}, language) });
  await button.click();
  await expect(dialog).toBeVisible();
  const boxes = await measure(page);
  const at = `at 1024x200: ${JSON.stringify(boxes)}`;
  test.info().annotations.push({ type: "1024x200", description: JSON.stringify(boxes) });
  // The layout this case relies on: more room above the button than below it.
  expect(boxes.buttonTop, at).toBeGreaterThan(boxes.height - boxes.buttonBottom);
  expect(boxes.top, at).toBeGreaterThanOrEqual(0);
  expect(boxes.left, at).toBeGreaterThanOrEqual(0);
  expect(boxes.right, at).toBeLessThanOrEqual(boxes.width);
  // Above the button, not over it.
  expect(boxes.bottom, at).toBeLessThanOrEqual(boxes.buttonTop);
  const search = dialog.getByRole("searchbox", { name: t("toolbar.time.search", {}, language) });
  await expect(search).toBeInViewport({ ratio: 1 });
  await search.focus();
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

// Both themes in both languages: the longer German labels move the button further left.
const VARIANTS = [
  { colorScheme: "light", locale: "en-US", language: "en" },
  { colorScheme: "dark", locale: "de-DE", language: "de" },
  { colorScheme: "light", locale: "de-DE", language: "de" },
  { colorScheme: "dark", locale: "en-US", language: "en" },
] as const;

for (const variant of VARIANTS) {
  test.describe(`${variant.colorScheme} theme, ${variant.language}`, () => {
    test.use({ colorScheme: variant.colorScheme, locale: variant.locale });

    test("the time range picker stays inside the window on a dashboard", async ({
      page,
      world,
    }) => {
      await signInOwner(page, variant.language);
      await page.goto(`/dashboards/${world.dashboardId}`);
      await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
      await checkWidths(page, variant.language);
      await checkShortWindow(page, variant.language);
      await checkHeightChange(page, variant.language);
    });

    test("the time range picker stays inside the window in Explore", async ({ page, world }) => {
      await signInOwner(page, variant.language);
      await page.goto(`/explore?source=${world.sourceId}`);
      await expect(
        page.getByLabel(t("explore.datasource", {}, variant.language)).first(),
      ).toBeVisible();
      await checkWidths(page, variant.language);
      await checkShortWindow(page, variant.language);
      await checkHeightChange(page, variant.language);
    });
  });
}
