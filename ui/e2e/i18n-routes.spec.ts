import type { BrowserContext, ConsoleMessage, Page } from "@playwright/test";
import { baseUrl } from "./support/api";
import { t } from "./support/i18n";
import { readRouteSeed } from "./support/routeSeed";
import { expect, signInOwner, test } from "./support/test";
import { SWEEP_PAGES, type SweepPage } from "./sweep/pages";

/**
 * Every page of the router (the sweep's list, which `ui.sweep.ts` holds against the router, plus
 * the two it reaches only through another page) shows its texts: each area's texts load with the
 * area (src/i18n/deferred.ts, gates.json), and a key no loaded catalog has would show as the key
 * and log "No text for the message key". Each page opens by its address, so the first page load
 * and the area's loading both run.
 *
 * The records the pages show come from the setup project (support/routeSeed.ts): made before
 * every other test, so this check changes nothing the tests beside it read.
 */

const MISSING = /No text for the message key (\S+)/;

/** Opened through the dashboard's Edit in the sweep; here by their own address. */
const BY_ADDRESS_ONLY: SweepPage[] = [
  {
    name: "panel editor",
    path: (world) => `/dashboards/${world.dashboardId}/panels/p1/edit`,
    ready: async (page, _world, language) => {
      await expect(
        page.getByRole("region", { name: t("dashboards.editor.title", {}, language) }),
      ).toBeVisible();
    },
  },
  {
    name: "dashboard settings",
    path: (world) => `/dashboards/${world.dashboardId}/settings`,
    ready: async (page, _world, language) => {
      await expect(
        page.getByRole("heading", { level: 1, name: t("dashboards.settings.title", {}, language) }),
      ).toBeVisible();
    },
  },
];

const PAGES = [...SWEEP_PAGES, ...BY_ADDRESS_ONLY];

for (const language of ["de", "en"] as const) {
  const locale = language === "de" ? "de-DE" : "en-US";

  test.describe(language, () => {
    test.use({ locale });

    test(
      "every page shows its texts, none falls back to its key",
      // German has the larger catalogs; the key sets of both languages are the same.
      language === "de" ? { tag: "@smoke" } : {},
      async ({ browser, page }) => {
        test.setTimeout(15 * 60_000);
        const { world, extras } = readRouteSeed();
        await signInOwner(page, language);
        const visitor = await browser.newContext({ baseURL: baseUrl(), locale });
        // Whatever a page logs, until it is closed, in both contexts, named after the page.
        let current = "sign-in";
        const missing: string[] = [];
        const listen = (context: BrowserContext) =>
          context.on("console", (message: ConsoleMessage) => {
            const key = MISSING.exec(message.text())?.[1];
            if (key !== undefined) missing.push(`${current}: ${key}`);
          });
        listen(page.context());
        listen(visitor);
        try {
          for (const one of PAGES) {
            current = one.name;
            const context = one.signedOut === true ? visitor : page.context();
            const opened: Page = await context.newPage();
            try {
              await one.prepare?.(opened);
              await opened.goto(one.path(world, extras));
              await one.ready(opened, world, language);
            } finally {
              await opened.close();
            }
          }
        } finally {
          await visitor.close();
        }
        expect(missing).toEqual([]);
        expect(PAGES.length).toBeGreaterThan(50);
      },
    );
  });
}
