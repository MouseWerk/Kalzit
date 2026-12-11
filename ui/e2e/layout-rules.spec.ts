import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import {
  judge,
  type Known,
  type Measured,
  measureLayout,
  ratchet,
  ratchetMessage,
  type Seen,
  type Violation,
  WIDTHS,
} from "./support/layout-rules";
import { MAIN_PAGES, type MainPage, openMainPage } from "./support/pages";
import { expect, signInOwner, test } from "./support/test";

/**
 * The layout relation rules (support/layout-rules.ts) on every main page, at 360, 768, 1280 and
 * 2560 px, in the light and the dark theme, and with the first menu of the header's actions open.
 * A violation fails the test unless it is known (layout-rules.known.json); a known one that is
 * gone fails it too, until its entry is removed, so the list only shrinks.
 */

const KNOWN = JSON.parse(
  readFileSync(join(import.meta.dirname, "layout-rules.known.json"), "utf8"),
) as Known[];

/** The pages the fast gate checks (@smoke): one of each header and list kind. */
const SMOKE = new Set(["home", "dashboards", "data sources", "members", "organization"]);

/** Settled: two measurements, a frame apart, agree. At most this many tries, 100 ms apart. */
const SETTLE_TRIES = 20;

let ownOrgId = "";
let teamId = "";

/** Pages beside MAIN_PAGES whose headers carry actions: an organization and a team. */
const DETAIL_PAGES: readonly MainPage[] = [
  {
    // "Open" and "..." beside the organization's name: the header the "..." bug of 5 Dec was in.
    name: "organization",
    path: () => `/admin/server/organizations/${ownOrgId}`,
    ready: async (page) => {
      await expect(
        page.locator('[data-layout-part="actions"] [aria-haspopup="menu"]'),
      ).toBeVisible();
    },
  },
  {
    name: "team",
    path: () => `/admin/org/teams/${teamId}`,
    ready: async (page, _world, language) => {
      await expect(
        page.getByRole("heading", { name: t("admin.teams.members", {}, language) }),
      ).toBeVisible();
    },
  },
];

test.beforeAll(async () => {
  const owner = await Api.owner();
  ownOrgId = owner.orgId;
  teamId = await owner.createTeam(unique("Plattform und Betrieb der Regionen"), []);
  await owner.dispose();
});

test.use({ reducedMotion: "reduce" });

/** Measures the page once it holds still: lazy parts and fonts in, nothing moving. */
async function settledMeasure(page: Page): Promise<Measured[]> {
  await page.waitForLoadState("networkidle").catch(() => {});
  let last = "";
  for (let attempt = 0; attempt < SETTLE_TRIES; attempt += 1) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const measured = await page.evaluate(measureLayout);
    const text = JSON.stringify(measured);
    if (text === last) {
      return measured;
    }
    last = text;
    await page.waitForTimeout(100);
  }
  throw new Error(`the page did not hold still within ${SETTLE_TRIES} measurements`);
}

/** Marks measured per kind over the whole test, shown with it in the report. */
const measuredCounts = new Map<string, number>();

async function violations(page: Page): Promise<Violation[]> {
  const measured = await settledMeasure(page);
  for (const one of measured) {
    measuredCounts.set(one.kind, (measuredCounts.get(one.kind) ?? 0) + 1);
  }
  return judge(measured);
}

// A known entry for a page this spec does not visit would never be seen gone, so the list could
// keep it for ever.
test("every known violation names a page and a width this spec checks @smoke", () => {
  const pages = new Set([...MAIN_PAGES, ...DETAIL_PAGES].map((main) => main.name));
  const strays = KNOWN.filter(
    (entry) => !pages.has(entry.page) || !(WIDTHS as readonly number[]).includes(entry.width),
  ).map((entry) => `${entry.page} at ${entry.width} px: ${entry.rule} ${entry.element}`);
  expect(strays, "entries in layout-rules.known.json for pages or widths not checked").toEqual([]);
});

for (const main of [...MAIN_PAGES, ...DETAIL_PAGES]) {
  const tag = SMOKE.has(main.name) ? " @smoke" : "";
  test(`${main.name}: layout rules at ${WIDTHS.join(", ")} px${tag}`, async ({ page, world }) => {
    measuredCounts.clear();
    await signInOwner(page, "en");
    const seen: Seen[] = [];
    const note = (width: number, where: string, found: Violation[]) => {
      seen.push(...found.map((violation) => ({ page: main.name, width, where, violation })));
    };
    // Opened once and then resized, as a window is: some pages are states that a second visit
    // would not reach again the same way (an editor with a draft).
    await page.setViewportSize({ width: WIDTHS[0], height: 900 });
    await openMainPage(page, main, world, "en");
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: "light" });
      note(width, "light", await violations(page));
      await page.emulateMedia({ colorScheme: "dark" });
      note(width, "dark", await violations(page));
      // An open state: the first menu among the header's actions.
      const more = page.locator('[data-layout-part="actions"] [aria-haspopup="menu"]').first();
      if (await more.isVisible()) {
        await more.click();
        await expect(page.getByRole("menu")).toBeVisible();
        note(width, "dark, menu open", await violations(page));
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
      }
    }
    test.info().annotations.push({
      type: "measured",
      description: [...measuredCounts].map(([kind, count]) => `${kind} ${count}`).join(", "),
    });
    measuredCounts.clear();
    const result = ratchet(main.name, WIDTHS, seen, KNOWN);
    expect(result.unexpected.length + result.fixed.length, ratchetMessage(result)).toBe(0);
  });
}

/**
 * Proof that the header rule catches the bug of 5 Dec (fixed in #511): at 360 px the "..." menu of
 * the Team page's header wrapped under the title, because the heading took the whole row. The
 * organization page has the same header (the admin Section); with its "Open" button hidden, the
 * "..." menu stands alone among the actions as it did there. With today's style the menu stays
 * beside the title and the rule reports nothing; with the heading's style from before the fix
 * (no flex basis: `0 1 auto`) it wraps under the title and the rule has to report it.
 */
test("header rule: catches the actions wrapped under the title (the bug of #511) @smoke", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await signInOwner(page, "en");
  await page.goto(`/admin/server/organizations/${ownOrgId}`);
  const actions = page.locator('[data-layout-part="actions"]');
  await expect(actions.locator('[aria-haspopup="menu"]')).toBeVisible();
  // Writes through the CSSOM, which the page's CSP allows.
  await actions.locator(":scope > :not(.menu-anchor)").evaluateAll((others: HTMLElement[]) => {
    for (const other of others) {
      other.style.display = "none";
    }
  });
  const title = page.locator('[data-layout="header"] h1');
  const actionsBelowTitle = async () =>
    actions.evaluate(
      (element, titleBottom) => element.getBoundingClientRect().top >= titleBottom - 1,
      await title.evaluate((element) => element.getBoundingClientRect().bottom),
    );
  const header = (found: Violation[]) =>
    found.filter((violation) => violation.rule === "header-actions-wrapped");
  expect(await actionsBelowTitle()).toBe(false);
  expect(header(await violations(page))).toEqual([]);

  // The heading's style before #511.
  await page
    .locator('[data-layout="header"] > [data-layout-part="title"]')
    .evaluate((heading: HTMLElement) => {
      heading.style.flex = "0 1 auto";
    });
  // The menu is under the title now, as on 5 Dec...
  expect(await actionsBelowTitle()).toBe(true);
  // ...and the rule says so.
  expect(header(await violations(page))).toEqual([
    expect.objectContaining({
      rule: "header-actions-wrapped",
      element: "div.admin-section__top > div.admin-section__header",
    }),
  ]);
});
