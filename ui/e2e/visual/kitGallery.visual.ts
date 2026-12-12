import type { Page } from "@playwright/test";
import { test as base, expect } from "../support/test";
import {
  EXTRA_THEMES,
  GALLERY_PATH,
  GROUPS,
  type Group,
  kitProject,
  restName,
  STEPS,
  sectionOf,
  stepName,
} from "./kitGallery";
import { readSeed, type Seed } from "./seed";
import { loaded, reverseSheets, settle, stageContext, stagePage } from "./stage";
import { COMPARABLE, NOT_COMPARABLE, shotName, THEMES, WIDTHS } from "./variants";

/**
 * The kit gallery (ui/src/kitGallery, board KitCss087 frames 9 and 13) in the visual comparison:
 * every group of kit components at rest and every state that needs a hover, a key or a click, in
 * light and dark at the width of the project (`kit 360`, `kit 1280`, `kit 1280@2x`), and at 1280
 * once in each further theme. The groups are compared with the style sheets in reverse order, too,
 * as the screens are (screens.visual.ts). The page is its own small build next to the app's
 * (scripts/kit-gallery.mjs), in the e2e and visual builds only.
 */

const test = base.extend<object, { seed: Seed }>({
  seed: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures a function takes from this pattern
    async ({}, use) => {
      await use(readSeed());
    },
    { scope: "worker" },
  ],
});

test.skip(!COMPARABLE, NOT_COMPARABLE);

function currentWidth() {
  const width = WIDTHS.find((candidate) => kitProject(candidate) === test.info().project.name);
  if (width === undefined) {
    throw new Error(`no width for the project ${test.info().project.name}`);
  }
  return width;
}

/** The gallery in a theme: a variant on its side of Light and Dark, or one of those two. */
async function openGallery(page: Page, scheme: "light" | "dark", variant?: string) {
  await stagePage(page);
  if (variant !== undefined) {
    // Read by public/theme-boot.js before the first paint.
    const key = scheme === "light" ? "kalzit.themeLight" : "kalzit.themeDark";
    await page.addInitScript(
      ([name, value]) => window.localStorage.setItem(name as string, value as string),
      [key, variant],
    );
  }
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(GALLERY_PATH);
  await expect(page.getByRole("heading", { name: "Kit gallery", level: 1 })).toBeVisible();
  await loaded(page);
  await settle(page);
}

for (const group of GROUPS) {
  test(`${restName(group)} at rest`, async ({ page, seed, consoleGuard }) => {
    const width = currentWidth();
    await stageContext(page.context(), seed.frozen);
    const wide = width.name === "1280";
    const themes = [
      ...THEMES.map((theme) => ({ name: theme as string, scheme: theme, variant: undefined })),
      ...(wide
        ? EXTRA_THEMES.map((theme) => ({
            name: theme.name as string,
            scheme: theme.scheme,
            variant: theme.name as string | undefined,
          }))
        : []),
    ];
    let tab = page;
    for (const [index, theme] of themes.entries()) {
      // A fresh page per theme: the theme of a page is read when it loads.
      if (index > 0) {
        const next = await page.context().newPage();
        await tab.close();
        tab = next;
      }
      await openGallery(tab, theme.scheme, theme.variant);
      await expectGroup(tab, group, shotName(width, restName(group), theme.name));
    }
    await consoleGuard.drain();
  });
}

async function expectGroup(page: Page, group: Group, name: string[]) {
  const section = sectionOf(page, group);
  await expect.soft(section).toHaveScreenshot(name);
  // The same picture with the style sheets in reverse order (board KitCss087, frame 11): equal
  // to the baseline pixel for pixel. Not while baselines are written.
  if (test.info().config.updateSnapshots === "none") {
    const sheets = await reverseSheets(page);
    await test.step(`reversed sheets: ${sheets.join(", ")}`, async () => {
      await expect.soft(section).toHaveScreenshot(name);
    });
  }
}

for (const step of STEPS) {
  test(`${stepName(step)}`, async ({ page, seed, consoleGuard }) => {
    const width = currentWidth();
    await stageContext(page.context(), seed.frozen);
    let tab = page;
    for (const [index, theme] of THEMES.entries()) {
      if (index > 0) {
        const next = await page.context().newPage();
        await tab.close();
        tab = next;
      }
      await openGallery(tab, theme);
      await step.run(tab);
      // Not settle(): that moves the pointer away, and the state may be the pointer on a part.
      await loaded(tab);
      // The window as it is: the group at its top and what the state opened in it.
      await expect.soft(tab).toHaveScreenshot(shotName(width, stepName(step), theme));
    }
    await consoleGuard.drain();
  });
}
