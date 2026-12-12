import type { Locator, Page } from "@playwright/test";
import type { Span } from "../src/api/generated/shapes";
import { checkoutSpans, TRACE_ID, TRACE_START } from "../src/panels/trace/test/fixture";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, signInOwner, test } from "./support/test";
import { fillQuery } from "./support/ui";

/**
 * Explore's result takes the room the window leaves below the query, down to the bottom of the
 * main area, instead of a fixed 24rem box: a drawing (the graph) fills it, a result sized by its
 * content (a table) is as tall as its content, at most that room, and scrolls inside beyond it.
 * The graph's floating parts (the selection bar with
 * its quick actions, the minimap, the answer of "Most important nodes") never cover each other.
 */

const STEP_MS = 15_000;
const SHOP =
  "MATCH (c:Customer)-[p:PLACED]->(o:Order)-[i:CONTAINS]->(pr:Product) RETURN c, p, o, i, pr";

/** What Chromium's software WebGL logs while Sigma draws (as in graph.spec.ts): not an error. */
const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element has no box");
  return box;
}

/** Runs the shop query in Explore and waits for the drawing; skips where WebGL is missing. */
async function drawnResult(
  page: Page,
  sourceId: string,
  source: string,
): Promise<{ result: Locator; stage: Locator }> {
  // On its own source: plain `/explore` opens the newest one, maybe another worker's.
  await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
  await selectOption(
    page.getByLabel(t("explore.datasource")),
    { label: source },
    {
      timeout: STEP_MS,
    },
  );
  await fillQuery(page, SHOP);
  await page.getByRole("button", { name: t("explore.run") }).click({ timeout: STEP_MS });
  const result = page.getByRole("region", { name: t("explore.result") });
  const stage = result.getByRole("application", { name: t("explore.result"), exact: true });
  const noWebgl = result.getByText(t("graph.notice.noWebgl"), { exact: true });
  await expect(stage.or(noWebgl)).toBeVisible({ timeout: STEP_MS });
  test.skip(await noWebgl.isVisible(), "this browser cannot draw graphs");
  return { result, stage };
}

/** Picks the rows of `names` in the graph's table (Ctrl adds), and back to the drawing. */
async function choose(result: Locator, names: readonly string[]): Promise<void> {
  const view = result.getByRole("group", { name: t("graph.view.label"), exact: true });
  await view.getByRole("button", { name: t("graph.view.table"), exact: true }).click();
  for (const [i, name] of names.entries()) {
    await result
      .getByRole("button", { name: new RegExp(`^${name}\\b`) })
      .first()
      .click({ modifiers: i === 0 ? [] : ["ControlOrMeta"], timeout: STEP_MS });
  }
  await view.getByRole("button", { name: t("graph.view.graph"), exact: true }).click();
}

test.describe("Explore result height and the graph's floating parts", () => {
  let sourceName = "";
  let sourceId = "";
  let graphAnalysis = "";
  let graphTemplate = "";

  test.beforeAll(async () => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    sourceName = unique("Shop graph for the result height");
    const owner = await Api.owner();
    try {
      sourceId = await owner.createSource(
        sourceName,
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
      graphAnalysis = await owner.createAnalysis({
        schemaVersion: 1,
        title: unique("Shop graph"),
        timeRange: null,
        targets: [{ refId: "A", datasourceId: sourceId, query: { cypher: SHOP } }],
        steps: [],
        visualization: { type: "network" },
      });
      // A search template: the orders of one customer, asked for on the page.
      graphTemplate = await owner.createAnalysis({
        schemaVersion: 1,
        title: "Orders of $customer",
        timeRange: null,
        targets: [
          {
            refId: "A",
            datasourceId: sourceId,
            query: {
              pattern: {
                nodes: [
                  {
                    id: "c",
                    labels: ["Customer"],
                    conditions: [{ property: "name", op: "eq", value: { param: "customer" } }],
                  },
                  { id: "o", labels: ["Order"] },
                ],
                edges: [{ id: "e1", from: "c", to: "o", types: ["PLACED"], direction: "out" }],
                parameters: [{ name: "customer", type: "string", label: "Customer" }],
              },
            },
          },
        ],
        steps: [],
        visualization: { type: "network" },
      });
    } finally {
      await owner.dispose();
    }
  });

  test("a graph on a saved analysis fills the page down to the bottom, also as a search template", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await signInOwner(page);
    const main = page.locator("#main");
    /** The room left below the result's box, down to the main area's bottom. */
    const below = async () => {
      const [box, area] = await Promise.all([boxOf(page.locator(".explore__panel")), boxOf(main)]);
      return area.y + area.height - (box.y + box.height);
    };
    const remPx = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    const result = page.getByRole("region", { name: t("explore.result") });
    // The drawing, named after the analysis.
    const stage = result.getByRole("application");
    const noWebgl = result.getByText(t("graph.notice.noWebgl"), { exact: true });

    await page.goto(`/explore/saved/${graphAnalysis}`, { timeout: STEP_MS });
    await expect(stage.or(noWebgl)).toBeVisible({ timeout: STEP_MS });
    test.skip(await noWebgl.isVisible(), "this browser cannot draw graphs");
    await expect.poll(below).toBeLessThanOrEqual(64);
    expect((await boxOf(stage)).height).toBeGreaterThan(24 * remPx);
    expect(await main.evaluate((m) => m.scrollHeight <= m.clientHeight + 1)).toBe(true);

    // The template: its inputs above, what it does beside; the drawing still reaches the bottom.
    await page.goto(`/explore/saved/${graphTemplate}`, { timeout: STEP_MS });
    await page.getByRole("textbox", { name: "Customer" }).fill("Ana", { timeout: STEP_MS });
    await page.getByRole("button", { name: t("graphPatterns.template.run"), exact: true }).click();
    await expect(stage).toBeVisible({ timeout: STEP_MS });
    await expect.poll(below).toBeLessThanOrEqual(64);
    expect((await boxOf(stage)).height).toBeGreaterThan(24 * remPx);
    // What the search does stays beside the result.
    await expect(page.getByRole("heading", { name: t("graphPatterns.about.title") })).toBeVisible();
  });

  for (const viewport of [
    { width: 1600, height: 1400 },
    { width: 3440, height: 1440 },
  ]) {
    test(`the graph fills the page down to the bottom of the main area at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await signInOwner(page);
      const { result, stage } = await drawnResult(page, sourceId, sourceName);
      // The result tab's box (the Inspect tab's is hidden and has no role then).
      const panel = result.getByRole("tabpanel");
      // The page fits the window: nothing to scroll, and the result's box ends at the main area's
      // bottom padding instead of after a fixed 24rem.
      const main = page.locator("#main");
      await expect
        .poll(async () => {
          const [panelBox, mainBox] = await Promise.all([boxOf(panel), boxOf(main)]);
          return mainBox.y + mainBox.height - (panelBox.y + panelBox.height);
        })
        .toBeLessThanOrEqual(64);
      const fits = await main.evaluate((m) => m.scrollHeight <= m.clientHeight + 1);
      expect(fits).toBe(true);
      const remPx = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
      const stageBox = await boxOf(stage);
      expect(stageBox.height).toBeGreaterThan(24 * remPx);
      // The renderer follows its box: its canvases are as tall as the drawing.
      await expect
        .poll(() =>
          stage.evaluate((s) => {
            const canvas = s.querySelector("canvas");
            return canvas === null ? 0 : canvas.getBoundingClientRect().height;
          }),
        )
        .toBeGreaterThan(stageBox.height - 2);
    });
  }

  test("the schema drawn as a graph fills the room; the schema as a list and the plan are as tall as their content", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1400 });
    await signInOwner(page);
    const { result } = await drawnResult(page, sourceId, sourceName);
    const main = page.locator("#main");
    /** The room left below a tab's box, down to the main area's bottom. */
    const below = async (panel: Locator) => {
      const [panelBox, mainBox] = await Promise.all([boxOf(panel), boxOf(main)]);
      return mainBox.y + mainBox.height - (panelBox.y + panelBox.height);
    };

    await test.step("the schema's drawing takes the room down to the bottom", async () => {
      await result.getByRole("tab", { name: t("explore.tab.schema") }).click();
      const schema = result.getByRole("tabpanel", { name: t("explore.tab.schema") });
      const drawing = schema.locator(".pattern-schema__drawing");
      await expect(drawing).toBeVisible({ timeout: STEP_MS });
      await expect.poll(() => below(schema)).toBeLessThanOrEqual(64);
      const remPx = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
      // Taller than the drawing's own cap of 28rem: it follows the box.
      expect((await boxOf(drawing)).height).toBeGreaterThan(28 * remPx);
      expect(await schema.evaluate((s) => s.scrollHeight <= s.clientHeight + 1)).toBe(true);
    });

    await test.step("the schema as a list ends after its rows", async () => {
      const schema = result.getByRole("tabpanel", { name: t("explore.tab.schema") });
      await schema
        .getByRole("radio", { name: t("graphPatterns.schema.list"), exact: true })
        .click();
      await expect(schema.getByRole("button", { name: /^Customer/ })).toBeVisible();
      await expect.poll(() => below(schema)).toBeGreaterThan(200);
      expect(await schema.evaluate((s) => s.scrollHeight <= s.clientHeight + 1)).toBe(true);
    });

    await test.step("the plan's tree ends after its rows", async () => {
      await result.getByRole("tab", { name: t("explore.tab.plan") }).click();
      const plan = result.getByRole("tabpanel", { name: t("explore.tab.plan") });
      await plan.getByRole("button", { name: t("graphPatterns.plan.explain") }).click();
      await expect(plan.getByRole("table", { name: t("graphPatterns.plan.caption") })).toBeVisible({
        timeout: STEP_MS,
      });
      await expect.poll(() => below(plan)).toBeGreaterThan(200);
      expect(await plan.evaluate((p) => p.scrollHeight <= p.clientHeight + 1)).toBe(true);
    });
  });

  for (const viewport of [
    { width: 2000, height: 736 },
    { width: 1280, height: 720 },
  ]) {
    test(`the selection bar is one group and covers neither the minimap nor the answer at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await signInOwner(page);
      const { result, stage } = await drawnResult(page, sourceId, sourceName);
      await choose(result, ["Ana", "Ben"]);
      await expect(stage).toBeVisible();
      await stage.scrollIntoViewIfNeeded();

      // The quick actions sit inside the selection bar (board Graph082, frame 8).
      // The floating bar, not the selection's section in the side sheet (same name).
      const selection = result
        .getByRole("group", { name: t("graphCanvas.selection.bar"), exact: true })
        .filter({
          has: page.getByRole("group", { name: t("graphCanvas.quick.bar"), exact: true }),
        });
      await expect(selection).toBeVisible();
      const quick = selection.getByRole("group", { name: t("graphCanvas.quick.bar"), exact: true });
      await expect(
        quick.getByRole("button", { name: t("graphCanvas.quick.findPath") }),
      ).toBeVisible();
      await quick.getByRole("button", { name: t("graphCanvas.quick.top"), exact: true }).click();
      const answer = result.getByRole("region", { name: t("graphCanvas.quick.top"), exact: true });
      await expect(answer).toBeVisible({ timeout: STEP_MS });

      const minimap = result.locator(".graph-minimap");
      await expect(minimap).toBeVisible();
      const [bar, map, sheet] = await Promise.all([
        boxOf(selection),
        boxOf(minimap),
        boxOf(answer),
      ]);
      expect(overlaps(bar, map), "selection bar over the minimap").toBe(false);
      expect(overlaps(sheet, map), "answer over the minimap").toBe(false);
      expect(overlaps(bar, sheet), "selection bar over the answer").toBe(false);
    });
  }

  test("at 1600 px the rectangle folds into More tools and is still offered there", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await signInOwner(page);
    const { result } = await drawnResult(page, sourceId, sourceName);
    const tools = result.getByRole("group", { name: /./ }).filter({
      has: page.getByRole("button", { name: t("graphCanvas.tools.more"), exact: true }),
    });
    await expect(
      tools.getByRole("button", { name: t("graphCanvas.tool.rect"), exact: true }),
    ).toHaveCount(0);
    await tools.getByRole("button", { name: t("graphCanvas.tools.more"), exact: true }).click();
    await expect(
      page.getByRole("menuitemradio", { name: t("graphCanvas.tool.rect"), exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("the rectangle's frame goes when the drag ends or is cancelled, and the focus ring goes with the pointer", async ({
    page,
  }) => {
    // Wide enough that the result's tool row shows the rectangle instead of folding it into
    // "More" (rowFold.ts).
    await page.setViewportSize({ width: 1920, height: 1000 });
    await signInOwner(page);
    const { result, stage } = await drawnResult(page, sourceId, sourceName);
    await stage.scrollIntoViewIfNeeded();
    const tools = result.getByRole("group", { name: /./ }).filter({
      has: page.getByRole("button", { name: t("graphCanvas.tool.rect"), exact: true }),
    });
    const rect = tools.getByRole("button", { name: t("graphCanvas.tool.rect"), exact: true });
    const frames = stage.locator(".graph__area");
    const box = await boxOf(stage);

    // A drag that ends: the area selects and the frame is gone.
    await rect.click();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await expect(frames).toHaveCount(1);
    await page.mouse.up();
    await expect(frames).toHaveCount(0);

    // Escape during a drag ends it without a frame left behind.
    await rect.click();
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3, { steps: 5 });
    await expect(frames).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(frames).toHaveCount(0);
    await page.mouse.up();
    await expect(frames).toHaveCount(0);

    // A key on the drawing shows the neutral focus ring; working on it with the pointer hides it.
    await stage.focus();
    await page.keyboard.press("Escape");
    await page.mouse.click(box.x + 15, box.y + box.height - 15);
    await expect(stage).toBeFocused();
    await expect.poll(() => stage.evaluate((s) => getComputedStyle(s).outlineStyle)).toBe("none");
    // A key after the click (Escape clears the selection) brings no bright frame back.
    await page.keyboard.press("Escape");
    await expect(stage).toBeFocused();
    await expect.poll(() => stage.evaluate((s) => getComputedStyle(s).outlineStyle)).toBe("none");
  });

  test("the keyboard brings the drawing's neutral ring back, inside its edges, and buttons inside keep theirs", async ({
    page,
  }) => {
    // Wide enough that the result's tool row shows the rectangle instead of folding it into
    // "More" (rowFold.ts).
    await page.setViewportSize({ width: 1920, height: 1000 });
    await signInOwner(page);
    const { result, stage } = await drawnResult(page, sourceId, sourceName);
    await stage.scrollIntoViewIfNeeded();
    const ring = (target: Locator) =>
      target.evaluate((s) => {
        const style = getComputedStyle(s);
        return { style: style.outlineStyle, offset: Number.parseFloat(style.outlineOffset) };
      });
    const tabUntil = async (target: Locator, key: "Tab" | "Shift+Tab") => {
      for (let i = 0; i < 40; i += 1) {
        if (await target.evaluate((s) => s === document.activeElement)) return;
        await page.keyboard.press(key);
      }
      throw new Error(`${key} never reached the element`);
    };

    // Tab from the graph's tools into the drawing: the neutral ring, drawn inside its edges.
    const rect = result.getByRole("button", { name: t("graphCanvas.tool.rect"), exact: true });
    await rect.focus();
    await tabUntil(stage, "Tab");
    await expect.poll(() => ring(stage)).toEqual({ style: "solid", offset: expect.any(Number) });
    expect((await ring(stage)).offset).toBeLessThan(0);

    // A click hides it; Tab away and Shift+Tab back brings it again.
    const box = await boxOf(stage);
    await page.mouse.click(box.x + 15, box.y + box.height - 15);
    await expect(stage).toBeFocused();
    await expect.poll(async () => (await ring(stage)).style).toBe("none");
    await page.keyboard.press("Tab");
    await expect(stage).not.toBeFocused();
    // The next stop, a button inside the drawing (the minimap's fold) or after it, has its ring.
    const next = page.locator(":focus");
    await expect.poll(async () => (await ring(next)).style).toBe("solid");
    await tabUntil(stage, "Shift+Tab");
    await expect.poll(async () => (await ring(stage)).style).toBe("solid");
  });
});

/**
 * How far the result's box reaches past its content: its padding and border, and nothing more
 * (no empty frame below a short table).
 */
async function slack(panel: Locator): Promise<number> {
  return panel.evaluate((box) => {
    const content = box.querySelector(".panel-content");
    const style = getComputedStyle(box);
    const frame =
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.paddingBottom) +
      Number.parseFloat(style.borderTopWidth) +
      Number.parseFloat(style.borderBottomWidth);
    const inner = content === null ? 0 : content.getBoundingClientRect().height;
    return box.getBoundingClientRect().height - inner - frame;
  });
}

const SHORT_TABLE =
  "SELECT region, ROUND(SUM(amount)) AS total FROM sales WHERE $__timeFilter(ts) GROUP BY region ORDER BY region";
const LONG_TABLE = "SELECT ts, region, amount FROM sales WHERE $__timeFilter(ts) ORDER BY ts";
/** The same rows as text, so Explore picks a table (a time column would pick a chart). */
const LONG_LABELS = "SELECT region || ' ' || ts AS label, region FROM sales ORDER BY ts";

test.describe("a result sized by its content", () => {
  async function analysis(sourceId: string, sql: string): Promise<string> {
    const owner = await Api.owner();
    try {
      return await owner.createAnalysis({
        schemaVersion: 1,
        title: unique("Umsatz je Region"),
        timeRange: { from: "now-6h", to: "now" },
        targets: [{ refId: "A", datasourceId: sourceId, query: { sql } }],
        steps: [],
        visualization: { type: "table", options: {} },
      });
    } finally {
      await owner.dispose();
    }
  }

  /** Runs a SQL query on the fixture's source in Explore and waits for the table. */
  async function exploreTable(
    page: Page,
    sourceId: string,
    sourceName: string,
    sql: string,
  ): Promise<Locator> {
    // On its own source: plain `/explore` opens the newest one, maybe another worker's.
    await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
    await selectOption(
      page.getByLabel(t("explore.datasource")),
      { label: sourceName },
      { timeout: STEP_MS },
    );
    await fillQuery(page, sql);
    await page.getByRole("button", { name: t("explore.run") }).click();
    const result = page.getByRole("region", { name: t("explore.result") });
    await expect(result.locator(".vt")).toBeVisible({ timeout: STEP_MS });
    return result;
  }

  /** Whether the table's own scroller (panels/table: `.vt`) scrolls, and how many rows it drew. */
  async function tableScroll(result: Locator): Promise<{ scrolls: boolean; rows: number }> {
    return result.locator(".vt").evaluate((s) => ({
      scrolls: s.scrollHeight > s.clientHeight + 1,
      rows: s.querySelectorAll("tr").length,
    }));
  }

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 2560, height: 1440 },
    { width: 375, height: 812 },
  ]) {
    test(`a short table's box ends after its rows, in Explore and on a saved analysis, at ${viewport.width}x${viewport.height}`, async ({
      page,
      world,
    }) => {
      await page.setViewportSize(viewport);
      await signInOwner(page);

      // Explore: four rows of a table, all drawn, no empty frame below them.
      let result = await exploreTable(
        page,
        world.sourceId,
        world.sourceName,
        SHORT_TABLE.replace(" WHERE $__timeFilter(ts)", ""),
      );
      await expect(result.getByText("West", { exact: true }).first()).toBeVisible();
      let panel = result.getByRole("tabpanel");
      await expect.poll(() => slack(panel)).toBeLessThanOrEqual(2);
      expect((await tableScroll(result)).scrolls).toBe(false);

      // A saved analysis of the same table.
      const id = await analysis(world.sourceId, SHORT_TABLE);
      await page.goto(`/explore/saved/${id}`, { timeout: STEP_MS });
      result = page.getByRole("region", { name: t("explore.result") });
      await expect(result.getByText("West", { exact: true }).first()).toBeVisible({
        timeout: STEP_MS,
      });
      panel = result.locator(".explore__panel");
      await expect.poll(() => slack(panel)).toBeLessThanOrEqual(2);
      expect((await tableScroll(result)).scrolls).toBe(false);
    });
  }

  test("a long table is capped at the room there is and scrolls inside, on a saved analysis and in Explore", async ({
    page,
    world,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await signInOwner(page);
    const main = page.locator("#main");
    const id = await analysis(world.sourceId, LONG_TABLE);
    await page.goto(`/explore/saved/${id}`, { timeout: STEP_MS });
    let result = page.getByRole("region", { name: t("explore.result") });
    await expect(result.locator(".vt")).toBeVisible({ timeout: STEP_MS });
    const panel = result.locator(".explore__panel");
    // The page does not grow with the rows: the box ends at the main area's bottom (its padding
    // below), which does not scroll, and the table scrolls inside it with only the rows in view
    // drawn.
    const below = async () => {
      const [box, area] = await Promise.all([boxOf(panel), boxOf(main)]);
      return area.y + area.height - (box.y + box.height);
    };
    const padding = await main.evaluate((m) =>
      Number.parseFloat(getComputedStyle(m).paddingBottom),
    );
    await expect.poll(below).toBeGreaterThanOrEqual(0);
    expect(Math.abs((await below()) - padding)).toBeLessThanOrEqual(2);
    expect(await main.evaluate((m) => m.scrollHeight <= m.clientHeight + 1)).toBe(true);
    let scroll = await tableScroll(result);
    expect(scroll.scrolls).toBe(true);
    expect(scroll.rows).toBeLessThan(100);

    // Explore: the same, below the query.
    result = await exploreTable(page, world.sourceId, world.sourceName, LONG_LABELS);
    scroll = await tableScroll(result);
    expect(scroll.scrolls).toBe(true);
    expect(scroll.rows).toBeLessThan(100);

    // Something tall above the box (an AI summary takes its own height there; a stand-in in the
    // same place here) leaves the box its least height, and nothing covers it.
    const remPx = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    await page.evaluate(() => {
      const panels = document.querySelector(".explore__panels");
      const card = document.createElement("section");
      card.className = "card";
      card.dataset.testid = "summary-stand-in";
      card.style.blockSize = "40rem";
      panels?.parentElement?.insertBefore(card, panels);
    });
    const tab = result.getByRole("tabpanel");
    await expect.poll(async () => (await boxOf(tab)).height).toBeGreaterThanOrEqual(24 * remPx - 1);
    const [card, box] = await Promise.all([
      boxOf(page.locator("[data-testid=summary-stand-in]")),
      boxOf(tab),
    ]);
    expect(card.y + card.height).toBeLessThanOrEqual(box.y + 1);
    expect((await tableScroll(result)).scrolls).toBe(true);
  });

  test("on a phone a long table keeps its natural height up to one screen, and the page scrolls", async ({
    page,
    world,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await signInOwner(page);
    const result = await exploreTable(page, world.sourceId, world.sourceName, LONG_LABELS);
    const tab = result.getByRole("tabpanel");
    const remPx = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    await expect.poll(async () => (await boxOf(tab)).height).toBeLessThanOrEqual(812);
    // Not the least height of a desktop result: about one screen tall.
    expect((await boxOf(tab)).height).toBeGreaterThan(24 * remPx);
    const scroll = await tableScroll(result);
    expect(scroll.scrolls).toBe(true);
    expect(scroll.rows).toBeLessThan(100);
    const pageScrolls = await page.evaluate(() => {
      const root = document.scrollingElement;
      return root !== null && root.scrollHeight > window.innerHeight + 1;
    });
    expect(pageScrolls).toBe(true);
  });

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 2560, height: 1440 },
  ]) {
    test(`a short trace with a span open keeps the room kept for a trace, so the span's details are not cut off, at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      // At 1280 the details lie over the waterfall of 12 spans, which alone is shorter; at 2560
      // they sit beside it.
      await page.setViewportSize(viewport);
      await signInOwner(page);
      const owner = await Api.owner();
      let sourceId: string;
      try {
        sourceId = await owner.createSource(unique("Tempo"), "tempo", {
          url: "http://127.0.0.1:3200",
        });
      } finally {
        await owner.dispose();
      }
      const spans: Span[] = checkoutSpans();
      await page.route(/\/api\/orgs\/[^/]+\/query$/, (route) => {
        const body = route.request().postDataJSON() as { queries: { refId: string }[] };
        const refId = body.queries[0]?.refId ?? "A";
        const trace = { traceId: TRACE_ID, spans };
        return route.fulfill({
          json: { results: { [refId]: { result: { shape: "trace", trace } } } },
        });
      });
      await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/schema$/, (route) =>
        route.fulfill({ json: { kind: "labels", labels: ["resource.service.name"], values: {} } }),
      );
      await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
      await page
        .getByRole("group", { name: t("traces.query.mode") })
        .getByRole("button", { name: t("traces.query.traceId"), exact: true })
        .click();
      await page
        .getByRole("textbox", { name: t("traces.query.traceId"), exact: true })
        .fill(TRACE_ID);
      await page.getByRole("button", { name: t("explore.run") }).click();
      const grid = page.getByRole("treegrid", { name: t("explore.result") });
      await expect(grid.getByRole("row")).toHaveCount(13, { timeout: STEP_MS });
      await grid.locator('[data-span="00f067aa0ba902b7"]').click();
      const detail = page.getByRole("complementary", { name: t("traces.span") });
      await expect(detail.getByText("A-2026-118204")).toBeAttached();

      // The trace's box is as tall as the room kept for a trace (42rem, at most the window less
      // 4rem), not more: no empty waterfall below; and the details fit inside.
      // The result's tab panel (the span's details have tab panels of their own).
      const tab = page.locator(".explore__panel:not([hidden])");
      const remPx = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
      const kept = Math.min(42 * remPx, viewport.height - 4 * remPx);
      expect(Math.abs((await boxOf(tab)).height - kept)).toBeLessThanOrEqual(1);
      expect(await detail.evaluate((d) => d.scrollHeight <= d.clientHeight + 1)).toBe(true);
    });
  }

  for (const viewport of [
    { width: 1600, height: 1000 },
    { width: 375, height: 812 },
  ]) {
    test(`a trace of hundreds of spans scrolls in its waterfall, drawing only the rows in view, at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await signInOwner(page);
      const owner = await Api.owner();
      let sourceId: string;
      try {
        sourceId = await owner.createSource(unique("Tempo"), "tempo", {
          url: "http://127.0.0.1:3200",
        });
      } finally {
        await owner.dispose();
      }
      // The source has no Tempo behind it: the page gets a trace of 612 spans.
      const spans: Span[] = checkoutSpans();
      const root = spans[0]?.spanId ?? "";
      const template = spans[2] as Span;
      for (let i = 0; i < 600; i += 1) {
        spans.push({
          ...template,
          spanId: (i + 1).toString(16).padStart(16, "0"),
          parentSpanId: root,
          operation: `step ${i}`,
          start: TRACE_START + i * 1000,
          duration: 900,
        });
      }
      await page.route(/\/api\/orgs\/[^/]+\/query$/, (route) => {
        const body = route.request().postDataJSON() as { queries: { refId: string }[] };
        const refId = body.queries[0]?.refId ?? "A";
        const trace = { traceId: TRACE_ID, spans };
        return route.fulfill({
          json: { results: { [refId]: { result: { shape: "trace", trace } } } },
        });
      });
      // Its schema (the labels a search offers), also answered here.
      await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/schema$/, (route) =>
        route.fulfill({ json: { kind: "labels", labels: ["resource.service.name"], values: {} } }),
      );
      await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
      await page
        .getByRole("group", { name: t("traces.query.mode") })
        .getByRole("button", { name: t("traces.query.traceId"), exact: true })
        .click();
      await page
        .getByRole("textbox", { name: t("traces.query.traceId"), exact: true })
        .fill(TRACE_ID);
      await page.getByRole("button", { name: t("explore.run") }).click();
      const grid = page.getByRole("treegrid", { name: t("explore.result") });
      await expect(grid.getByRole("row").nth(3)).toBeVisible({ timeout: STEP_MS });

      // The waterfall is the scroller, not the trace around it, and draws a window of rows.
      const state = await page.locator(".trace-grid").evaluate((g) => ({
        scrolls: g.scrollHeight > g.clientHeight + 1,
        rows: g.querySelectorAll(".trace-row").length,
      }));
      expect(state.scrolls).toBe(true);
      expect(state.rows).toBeLessThan(200);

      // The trace's box is at most the window's height; on a phone the page scrolls past it.
      const tab = page.getByRole("region", { name: t("explore.result") }).getByRole("tabpanel");
      expect((await boxOf(tab)).height).toBeLessThanOrEqual(viewport.height);
      if (viewport.width < 768) {
        const pageScrolls = await page.evaluate(() => {
          const root = document.scrollingElement;
          return root !== null && root.scrollHeight > window.innerHeight + 1;
        });
        expect(pageScrolls).toBe(true);
      }

      // The keyboard walks past the fold: the waterfall follows the focused row.
      await grid.getByRole("row").nth(2).focus();
      for (let i = 0; i < 40; i += 1) await page.keyboard.press("ArrowDown");
      const inView = await page.evaluate(() => {
        const row = document.activeElement;
        const scroller = document.querySelector(".trace-grid");
        if (row === null || scroller === null || !scroller.contains(row)) return false;
        const r = row.getBoundingClientRect();
        const g = scroller.getBoundingClientRect();
        return r.top >= g.top - 1 && r.bottom <= g.bottom + 1 && scroller.scrollTop > 0;
      });
      expect(inView).toBe(true);
    });
  }
});
