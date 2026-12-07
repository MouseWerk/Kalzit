import type { Page } from "@playwright/test";
import { Api } from "./support/api";
import { clippingMessage, judgeClipping, measureClipping } from "./support/clipping";
import { expect, signInOwner, test } from "./support/test";

/**
 * No panel cuts its text in a short panel: every panel type, 2 and 3 grid rows high, with long
 * German names, at a phone, a laptop, a desktop and an ultrawide width, in both themes. A line of
 * text that a box cuts through (the owner's bar gauge name "Thüringen" with its top missing) or a
 * scroll container whose start cannot be reached fails with the panel, the element and the cut.
 * The rules are in support/clipping.ts.
 */

/** The 16 German states, the longest names first among them, with a share each. */
const LAENDER = [
  ["Mecklenburg-Vorpommern", 22.1],
  ["Nordrhein-Westfalen", 31.4],
  ["Schleswig-Holstein", 18.7],
  ["Baden-Württemberg", 27.9],
  ["Niedersachsen", 19.3],
  ["Rheinland-Pfalz", 16.2],
  ["Sachsen-Anhalt", 12.8],
  ["Brandenburg", 15.5],
  ["Thüringen", 14.4],
  ["Saarland", 9.6],
  ["Sachsen", 21.0],
  ["Bayern", 29.8],
  ["Hessen", 20.4],
  ["Berlin", 25.7],
  ["Hamburg", 23.3],
  ["Bremen", 11.1],
] as const;

const laender = (count: number) =>
  LAENDER.slice(0, count)
    .map(([name, share]) => `SELECT '${name}' AS land, ${share} AS anteil`)
    .join(" UNION ALL ");

/** The owner's case first: one value named "Thüringen" (a single row is named by its field). */
const THUERINGEN = 'SELECT 14.4 AS "Thüringen"';
const SERIES =
  'SELECT ts AS time, amount AS "Umsatz in Mecklenburg-Vorpommern" FROM sales WHERE $__timeFilter(ts) ORDER BY ts';
const STATES =
  "SELECT ts AS time, CASE WHEN amount > 120 THEN 'Überlastet' ELSE 'Betriebsbereit' END AS zustand FROM sales WHERE region = 'Nord' AND $__timeFilter(ts) ORDER BY ts";
const MARKDOWN =
  "## Öffnungszeiten je Bundesland\n\nDer Anteil der Einrichtungen, die werktags nach 18 Uhr geöffnet haben, in Prozent.";

interface PanelCase {
  type: string;
  title: string;
  sql?: string;
  options?: Record<string, unknown>;
}

const CASES: PanelCase[] = [
  {
    type: "bargauge",
    title: "Öffnungszeiten je Bundesland (% der Einrichtungen)",
    sql: THUERINGEN,
    options: { reducer: "last", orientation: "horizontal", displayMode: "basic" },
  },
  {
    type: "bargauge",
    title: "Balken, Namen oben, eine Zeile",
    sql: THUERINGEN,
    options: { reducer: "last", orientation: "horizontal", namePlacement: "top" },
  },
  {
    type: "bargauge",
    title: "Balken, vier Länder",
    sql: laender(4),
    options: { reducer: "last", orientation: "horizontal", displayMode: "basic" },
  },
  {
    type: "bargauge",
    title: "Balken, alle Länder",
    sql: laender(16),
    options: { reducer: "last", orientation: "horizontal", displayMode: "basic" },
  },
  {
    type: "bargauge",
    title: "Balken, alle Länder, Namen oben",
    sql: laender(16),
    options: { reducer: "last", orientation: "horizontal", namePlacement: "top" },
  },
  {
    type: "bargauge",
    title: "Balken, LCD",
    sql: laender(4),
    options: { reducer: "last", orientation: "horizontal", displayMode: "lcd" },
  },
  {
    type: "bargauge",
    title: "Balken, senkrecht",
    sql: laender(4),
    options: { reducer: "last", orientation: "vertical" },
  },
  { type: "stat", title: "Anteil in Thüringen", sql: THUERINGEN, options: { reducer: "last" } },
  {
    type: "stat",
    title: "Drei Länder mit Namen",
    sql: laender(3),
    options: { reducer: "last", textMode: "valueAndName" },
  },
  {
    type: "stat",
    title: "Umsatz mit Verlauf",
    sql: SERIES,
    options: { reducer: "last", graphMode: "area" },
  },
  { type: "gauge", title: "Anteil, Tacho", sql: laender(3), options: { reducer: "last" } },
  { type: "timeseries", title: "Umsatz über die Zeit", sql: SERIES },
  { type: "bar", title: "Anteil je Bundesland, Säulen", sql: laender(4) },
  { type: "table", title: "Anteil je Bundesland, Tabelle", sql: laender(16) },
  { type: "piechart", title: "Anteile je Bundesland, Torte", sql: laender(4) },
  { type: "histogram", title: "Verteilung der Beträge", sql: SERIES },
  { type: "heatmap", title: "Wärmebild der Beträge", sql: SERIES },
  { type: "state-timeline", title: "Zustand im Zeitverlauf", sql: STATES },
  { type: "status-history", title: "Zustandsverlauf", sql: STATES },
  { type: "trend", title: "Trend der Beträge", sql: SERIES },
  { type: "xy", title: "Punktwolke der Anteile", sql: laender(4) },
  // The map panel joins once its files are free again (PANEL-47 in
  // docs/quality/ui/panel-clipping.md): its status line still stands out of a 2-row panel.
  { type: "documents", title: "Dokumente (Tabelle statt Dokumenten)", sql: laender(4) },
  { type: "schema", title: "Schema (Tabelle statt Dokumenten)", sql: laender(4) },
  { type: "distribution", title: "Verteilung der Felder", sql: laender(4) },
  { type: "document", title: "Einzelnes Dokument", sql: laender(1) },
  { type: "network", title: "Netz (Tabelle statt Graph)", sql: laender(4) },
  { type: "hierarchy", title: "Hierarchie (Tabelle statt Graph)", sql: laender(4) },
  { type: "path", title: "Pfade (Tabelle statt Graph)", sql: laender(4) },
  { type: "trace", title: "Ablauf (Tabelle statt Trace)", sql: laender(4) },
  { type: "text", title: "Hinweis zu den Öffnungszeiten", options: { content: MARKDOWN } },
];

/** Grid heights of a short panel. */
const HEIGHTS = [2, 3] as const;
/** Six of 24 columns, so four panels stand side by side on wide screens. */
const WIDTH = 6;

let dashboardId = "";
const panelIds: string[] = [];

test.beforeAll(async ({ world }) => {
  const owner = await Api.owner();
  const panels = HEIGHTS.flatMap((h, row) =>
    CASES.map((c, i) => {
      const id = `p${h}-${i}`;
      panelIds.push(id);
      const columnsPerRow = 24 / WIDTH;
      const y =
        row * Math.ceil(CASES.length / columnsPerRow) * 3 + Math.floor(i / columnsPerRow) * h;
      return {
        id,
        type: c.type,
        title: `${c.title} (h=${h})`,
        grid: { x: (i % columnsPerRow) * WIDTH, y, w: WIDTH, h },
        targets:
          c.sql === undefined
            ? []
            : [{ refId: "A", datasourceId: world.sourceId, query: { sql: c.sql } }],
        options: c.options ?? {},
      };
    }),
  );
  dashboardId = await owner.createDashboard({
    schemaVersion: 1,
    title: "Kurze Panels",
    timeRange: { from: "now-6h", to: "now" },
    variables: [],
    panels,
  });
  await owner.dispose();
});

/** Opens the dashboard and waits until every panel has its result. */
async function open(page: Page): Promise<void> {
  await signInOwner(page, "de");
  await page.goto(`/dashboards/${dashboardId}`);
  const cards = page.locator("[data-panel-id]");
  await expect(cards).toHaveCount(panelIds.length);
  await expect(page.locator('[data-panel-id][aria-busy="true"]')).toHaveCount(0);
  await settled(page);
}

/** Frames to wait at most for the panels' layout to stop changing. */
const SETTLE_FRAMES = 120;

/**
 * Waits until the fonts are drawn and the panels' layout is still: panels measure their box and
 * draw again, the bar gauge in several passes (size, metrics, value step, columns to rows). Still
 * means two measurements of every box in the panels, a frame apart, that are the same. This waits
 * for the layout; the check itself runs once.
 */
async function settled(page: Page): Promise<void> {
  const still = await page.evaluate(async (frames) => {
    await document.fonts.ready;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const boxes = () =>
      [...document.querySelectorAll("[data-panel-id], [data-panel-id] *")]
        .map((e) => {
          const r = e.getBoundingClientRect();
          return `${r.x},${r.y},${r.width},${r.height}`;
        })
        .join(";");
    let last = boxes();
    for (let i = 0; i < frames; i += 1) {
      await frame();
      const now = boxes();
      if (now === last) return true;
      last = now;
    }
    return false;
  }, SETTLE_FRAMES);
  expect(still, "the panels' layout kept changing").toBe(true);
}

async function clippedPanels(page: Page): Promise<string[]> {
  const report: string[] = [];
  for (const id of panelIds) {
    const card = page.locator(`[data-panel-id="${id}"]`);
    await card.scrollIntoViewIfNeeded();
    const found = judgeClipping(await measureClipping(card));
    if (found.length > 0) {
      const title = (await card.locator("h2").first().textContent()) ?? id;
      report.push(`${title}\n${clippingMessage(found)}`);
    }
  }
  return report;
}

for (const width of [360, 1024, 1440, 3440] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${width} px, ${colorScheme}`, () => {
      test.use({ colorScheme, viewport: { width, height: 1000 }, locale: "de-DE" });

      test("no short panel cuts its text", async ({ page }) => {
        await open(page);
        const report = await clippedPanels(page);
        expect(report, report.join("\n\n")).toEqual([]);
      });
    });
  }
}
