import type { ConsoleMessage, Page } from "@playwright/test";
import { baseUrl } from "./support/api";
import { test as base, expect, signInOwner } from "./support/test";
import { type Extras, SWEEP_PAGES, type SweepPage, seedExtras } from "./sweep/pages";

/**
 * Every page of the router (the sweep's list, which `ui.sweep.ts` holds against the router)
 * shows its texts: each area's texts load with the area (src/i18n/deferred.ts, gates.json), and
 * a key no loaded catalog has would show as the key and log "No text for the message key".
 * Each page opens by its address, so the first page load and the area's loading both run.
 */

const test = base.extend<object, { extras: Extras }>({
  extras: [
    async ({ world }, use) => {
      await use(await seedExtras(world));
    },
    { scope: "worker" },
  ],
});

const MISSING = /No text for the message key (\S+)/;

async function open(
  page: Page,
  sweepPage: SweepPage,
  path: string,
  ready: () => Promise<void>,
  missing: string[],
): Promise<void> {
  const listen = (message: ConsoleMessage) => {
    const key = MISSING.exec(message.text())?.[1];
    if (key !== undefined) missing.push(`${sweepPage.name}: ${key}`);
  };
  page.on("console", listen);
  try {
    await sweepPage.prepare?.(page);
    await page.goto(path);
    await ready();
  } finally {
    page.off("console", listen);
  }
}

for (const language of ["de", "en"] as const) {
  test.describe(language, () => {
    test.use({ locale: language === "de" ? "de-DE" : "en-US" });

    test(
      "every page shows its texts, none falls back to its key",
      // German has the larger catalogs; the key sets of both languages are the same.
      language === "de" ? { tag: "@smoke" } : {},
      async ({ browser, page, world, extras }) => {
        test.setTimeout(15 * 60_000);
        await signInOwner(page, language);
        const visitor = await browser.newContext({
          baseURL: baseUrl(),
          locale: language === "de" ? "de-DE" : "en-US",
        });
        const missing: string[] = [];
        try {
          for (const sweepPage of SWEEP_PAGES) {
            const target = await (sweepPage.signedOut === true
              ? visitor
              : page.context()
            ).newPage();
            await open(
              target,
              sweepPage,
              sweepPage.path(world, extras),
              () => sweepPage.ready(target, world, language),
              missing,
            );
            await target.close();
          }
        } finally {
          await visitor.close();
        }
        expect(missing).toEqual([]);
        expect(SWEEP_PAGES.length).toBeGreaterThan(50);
      },
    );
  });
}
