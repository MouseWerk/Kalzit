import type { Locator, Page } from "@playwright/test";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, signInOwner, test } from "./support/test";
import { fillQuery } from "./support/ui";

/**
 * Explore's result takes the room the window leaves below the query, down to the bottom of the
 * main area, instead of a fixed 24rem box; and the graph's floating parts (the selection bar with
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
  source: string,
): Promise<{ result: Locator; stage: Locator }> {
  await page.goto("/explore", { timeout: STEP_MS });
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

  test.beforeAll(async () => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    sourceName = unique("Shop graph for the result height");
    const owner = await Api.owner();
    try {
      await owner.createSource(
        sourceName,
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
    } finally {
      await owner.dispose();
    }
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
      const { result, stage } = await drawnResult(page, sourceName);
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

  for (const viewport of [
    { width: 2000, height: 736 },
    { width: 1280, height: 720 },
  ]) {
    test(`the selection bar is one group and covers neither the minimap nor the answer at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await signInOwner(page);
      const { result, stage } = await drawnResult(page, sourceName);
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

  test("the rectangle's frame goes when the drag ends or is cancelled, and the focus ring goes with the pointer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await signInOwner(page);
    const { result, stage } = await drawnResult(page, sourceName);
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
    await page.setViewportSize({ width: 1600, height: 1000 });
    await signInOwner(page);
    const { result, stage } = await drawnResult(page, sourceName);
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
