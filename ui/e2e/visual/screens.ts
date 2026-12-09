import type { Locator, Page } from "@playwright/test";
import { FAKE_GRAPH_SCHEMA, graphOutcome } from "../../src/features/datasources/test/fakeGraph";
import { outcomeLines } from "../../src/test/fakeQueryStream";
import { type Language, t } from "../support/i18n";
import { expect } from "../support/test";
import { fillQuery } from "../support/ui";
import { SWEEP_PAGES, type SweepPage } from "../sweep/pages";
import type { Seed } from "./seed";

/**
 * The screens the visual comparison takes pictures of: every page of the UI sweep (sweep/pages.ts,
 * which its own test holds against the router, so a new route lands here too), plus Explore with
 * the result shapes the sweep does not open (documents and graph). The setup steps are taken
 * by setup.visual.ts, on the fresh server.
 */
export interface Screen {
  name: string;
  path: (seed: Seed) => string;
  signedOut: boolean;
  prepare?: (page: Page) => Promise<void>;
  ready: (page: Page, seed: Seed, language: Language) => Promise<void>;
  /** Parts of the page that change while it is shown (a countdown), masked in the picture. */
  masks?: (page: Page) => Locator[];
}

const fromSweep = (page: SweepPage): Screen => ({
  name: page.name,
  path: (seed) => page.path(seed.world, seed.extras),
  signedOut: page.signedOut === true,
  ...(page.prepare === undefined ? {} : { prepare: page.prepare }),
  ready: (opened, seed, language) => page.ready(opened, seed.world, language),
});

/**
 * Pages that need another state here. The sweep makes a new report on each visit of the reports
 * list, which would add a row to every later picture; here the list shows the report the setup
 * made. The public dashboard opens the link whose window reaches the fixed moment (seed.ts).
 */
const OVERRIDES: Readonly<Record<string, Partial<Screen>>> = {
  "public dashboard": { path: (seed) => `/public/dashboards/${seed.publicToken}` },
  // "Send again in 59 s" counts down once a second from the moment the link was sent.
  "register: inbox": {
    masks: (page) => [page.getByRole("button", { name: /^Send again in \d+ s$/ })],
  },
  // On this page alone the sidebar and the settings list were drawn at a sub-pixel offset in
  // about every second run at 1280 px, scrolled or not, while the section beside them stayed the
  // same (cause not found; both are sticky). They are masked here; every other screen shows them.
  "cors in use": {
    masks: (page) => [page.locator(".shell__sidebar"), page.locator(".settings-nav")],
  },
  reports: {
    ready: async (page, _seed, language) => {
      await expect(
        page.getByRole("heading", { name: t("reports.title", {}, language), exact: true }).first(),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: /^Wochenbericht Vertrieb/ })).toBeVisible();
    },
  },
};

/**
 * Steps after a sweep page reached its state. The page scrolls the CORS check's result into view;
 * here the window goes to a whole-pixel position worked out from the layout instead: the
 * result's top a fixed distance below the window's top.
 */
const AFTER: Readonly<Record<string, (page: Page) => Promise<void>>> = {
  "cors in use": async (page) => {
    await page.evaluate(() => {
      const result = document.querySelector(".s75-code");
      if (result !== null) {
        const top = result.getBoundingClientRect().top + window.scrollY;
        window.scrollTo(0, Math.max(0, Math.round(top) - 240));
      }
    });
  },
};

/** The Neo4j source's answers: the fake graph of the UI tests, and its schema. */
async function graphAnswers(page: Page): Promise<void> {
  // Graph queries answer as a stream (docs/api/datasources.md, "Streamed graph queries").
  await page.route(/\/api\/orgs\/[^/]+\/query(\/stream)?$/, async (route) => {
    const body = route.request().postDataJSON() as {
      queries: { refId: string; query: Record<string, unknown> }[];
      variables?: Record<string, unknown>;
    };
    const item = body.queries[0];
    if (item === undefined || typeof item.query.cypher !== "string") {
      return route.fallback();
    }
    const outcome = graphOutcome(item.query.cypher, body.variables ?? {});
    if (route.request().url().endsWith("/stream")) {
      const lines = [...outcomeLines(item.refId, outcome), { type: "done" }];
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
      });
    }
    return route.fulfill({ json: { results: { [item.refId]: outcome } } });
  });
  await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/schema(\?|$)/, (route) =>
    route.fulfill({ json: FAKE_GRAPH_SCHEMA }),
  );
}

const SHOP = "MATCH (c:Customer)-[b:BOUGHT]->(p:Product) RETURN c, b, p";

const EXTRA: Screen[] = [
  {
    name: "explore documents",
    path: (seed) => `/explore?source=${seed.documentsSourceId}`,
    signedOut: false,
    ready: async (page, _seed, language) => {
      const run = page.getByRole("button", { name: t("explore.run", {}, language) });
      await expect(run).toBeEnabled();
      await run.click();
      await expect(
        page.getByRole("region", { name: t("explore.result", {}, language) }),
      ).toContainText(t("documents.summary.countMany", { count: 12 }, language));
    },
  },
  {
    name: "explore graph",
    path: (seed) => `/explore?source=${seed.graphSourceId}`,
    signedOut: false,
    prepare: graphAnswers,
    ready: async (page, _seed, language) => {
      await fillQuery(page, SHOP);
      await page.getByRole("button", { name: t("explore.run", {}, language) }).click();
      await expect(
        page.getByRole("region", { name: t("explore.result", {}, language) }).locator("canvas"),
      ).not.toHaveCount(0);
    },
  },
];

export const SCREENS: readonly Screen[] = [
  ...SWEEP_PAGES.map((page) => {
    const screen: Screen = { ...fromSweep(page), ...OVERRIDES[page.name] };
    const after = AFTER[page.name];
    return after === undefined
      ? screen
      : {
          ...screen,
          ready: async (opened: Page, seed: Seed, language: Language) => {
            await screen.ready(opened, seed, language);
            await after(opened);
          },
        };
  }),
  ...EXTRA,
];
