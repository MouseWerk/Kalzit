import type { Locator, Page } from "@playwright/test";
import { FAKE_GRAPH_SCHEMA, graphOutcome } from "../../src/features/datasources/test/fakeGraph";
import { fulfillStream } from "../support/graphStream";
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
  // Explore as it opens from the navigation, without a source in the address. The sweep names
  // the world's source there, as other workers of the e2e run may have just made a newer one;
  // this server is seeded once and nothing else makes sources, so its newest source (the seed's
  // graph source, made last) is the same in every run.
  explore: { path: () => "/explore" },
  "explore result": { path: () => "/explore" },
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
  // Explore reads graph queries as a stream (board Graph087); the same answer, line by line.
  await page.route(/\/api\/orgs\/[^/]+\/query(\/stream)?$/, async (route) => {
    const body = route.request().postDataJSON() as {
      queries: { refId: string; query: Record<string, unknown> }[];
      variables?: Record<string, unknown>;
    };
    const item = body.queries[0];
    if (item === undefined || typeof item.query.cypher !== "string") {
      return route.fallback();
    }
    const answer = {
      results: { [item.refId]: graphOutcome(item.query.cypher, body.variables ?? {}) },
    };
    return new URL(route.request().url()).pathname.endsWith("/stream")
      ? fulfillStream(route, answer)
      : route.fulfill({ json: answer });
  });
  await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/schema(\?|$)/, (route) =>
    route.fulfill({ json: FAKE_GRAPH_SCHEMA }),
  );
}

const SHOP = "MATCH (c:Customer)-[b:BOUGHT]->(p:Product) RETURN c, b, p";

/** Every panel's query fails at the data source, as when its server cannot be reached. */
async function failingPanels(page: Page): Promise<void> {
  await page.route(/\/panels\/[^/]+\/query(\?|$)/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { results?: Record<string, unknown> };
    const error = {
      code: "datasource_error",
      reason: "source.connect_refused",
      message: "connection refused",
      params: { address: "127.0.0.1:5432" },
    };
    const results = Object.fromEntries(
      Object.keys(body.results ?? {}).map((refId) => [refId, { error }]),
    );
    await route.fulfill({ response, json: { ...body, results } });
  });
}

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
  // The warning notices (board KitCss087.dc.html, D15): plain http and the certificate check off.
  {
    name: "data source warnings",
    path: () => "/data-sources/new?kind=prometheus",
    signedOut: false,
    ready: async (page, _seed, language) => {
      const url = page.getByRole("textbox", {
        name: t("datasources.settings.url", {}, language),
        exact: true,
      });
      await expect(url).toBeVisible();
      await url.fill("http://prometheus.lager:9090");
      await page
        .getByRole("button", { name: new RegExp(`^${t("datasources.section.tls", {}, language)}`) })
        .click();
      await page
        .getByRole("checkbox", { name: t("datasources.settings.tlsSkipVerify", {}, language) })
        .check();
      for (const key of ["datasources.tlsTrust.plainWarning", "datasources.tlsTrust.skipWarning"]) {
        await expect(page.getByText(t(key, {}, language))).toBeVisible();
      }
    },
  },
  // A panel that failed: the marker in its header and its details, the icons at 16 px (D20).
  {
    name: "dashboard failed panels",
    path: (seed) => `/dashboards/${seed.world.dashboardId}`,
    signedOut: false,
    prepare: failingPanels,
    ready: async (page, _seed, language) => {
      const marker = page.locator(".panel-problem__marker").first();
      await expect(marker).toBeVisible();
      await marker.click();
      await expect(
        page.getByRole("dialog").getByRole("button", {
          name: t("dashboards.panelError.copy", {}, language),
        }),
      ).toBeVisible();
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
