import type { Page } from "@playwright/test";
import { Api, regionDashboard, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";
import { startEditing } from "./support/ui";

/** The sticky parts of a dashboard, by their place in the window. */
interface Sample {
  /** What scrolled: the main area next to the sidebar, or the document on a phone. */
  scroller: "main" | "document";
  scrollY: number;
  bar: number;
  toolbar: number;
  /** The inspector's drawer, while a panel is selected in edit mode. */
  drawer: number | null;
}

/** A dashboard of ten panels below each other, long enough to scroll well past the bars. */
async function longDashboard(sourceId: string): Promise<string> {
  const owner = await Api.owner();
  const model = regionDashboard(unique("Lang"), sourceId);
  const [first] = model.panels as Record<string, unknown>[];
  model.panels = Array.from({ length: 10 }, (_, i) => ({
    ...first,
    id: `p${i + 1}`,
    title: `Sales ${i + 1}`,
    grid: { x: 0, y: i * 8, w: 12, h: 8 },
  }));
  const id = await owner.createDashboard(model);
  await owner.dispose();
  return id;
}

/**
 * Scrolls the page's scroll container (the main area next to the sidebar) in small steps from
 * the top to its end, as a wheel does, and records where the top bar, the toolbar and the
 * inspector's drawer are after each step has been painted.
 */
function scrollInSteps(page: Page): Promise<Sample[]> {
  return page.evaluate(async () => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`${selector} is missing`);
      return element.getBoundingClientRect();
    };
    const painted = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const main = document.querySelector<HTMLElement>(".shell__main");
    const scroller =
      main !== null && getComputedStyle(main).overflowY === "auto"
        ? main
        : (document.scrollingElement ?? document.documentElement);
    const end = scroller.scrollHeight - scroller.clientHeight;
    const steps = [...Array.from({ length: 41 }, (_, i) => i * 3), 200, 400, end];
    const samples: Sample[] = [];
    for (const y of steps) {
      scroller.scrollTo(0, y);
      await painted();
      samples.push({
        scroller: scroller === main ? "main" : "document",
        scrollY: scroller.scrollTop,
        bar: box(".top-bar").top,
        toolbar: box(".dash-toolbar").top,
        drawer: document.querySelector(".dash-inspector")?.getBoundingClientRect().top ?? null,
      });
    }
    return samples;
  });
}

/**
 * Next to the sidebar (every window here is wider than a phone) the main area scrolls, and the
 * top bar stays at the window's top. Every sample within half a pixel of the first: the toolbar
 * and the inspector's drawer rest where they stick.
 */
function expectNoMovement(samples: Sample[]): void {
  const [rest] = samples;
  if (rest === undefined) throw new Error("no samples");
  expect(Math.abs(rest.bar), "top bar at the window's top").toBeLessThanOrEqual(0.5);
  for (const sample of samples) {
    const at = `at scrollY ${sample.scrollY}`;
    expect(sample.scroller, `what scrolled ${at}`).toBe("main");
    expect(sample.bar, `top bar ${at}`).toBeCloseTo(rest.bar, 0);
    // Right below the top bar from the start, not first a few pixels lower.
    expect(Math.abs(sample.toolbar - rest.toolbar), `toolbar ${at}`).toBeLessThanOrEqual(0.5);
    if (rest.drawer !== null) {
      expect(sample.drawer, `drawer ${at}`).not.toBeNull();
      expect(Math.abs((sample.drawer ?? 0) - rest.drawer), `drawer ${at}`).toBeLessThanOrEqual(0.5);
    }
  }
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
]) {
  test(`${viewport.width}x${viewport.height}: the toolbar rests where it sticks and never moves while the dashboard scrolls`, async ({
    page,
    world,
  }) => {
    const id = await longDashboard(world.sourceId);
    await page.setViewportSize(viewport);
    await signInOwner(page);
    await page.goto(`/dashboards/${id}`);
    await expect(page.getByRole("group", { name: "Sales 1", exact: true })).toBeVisible();
    // No column beside the panels any more: the canvas has the whole width.
    await expect(page.locator(".dash-rail")).toHaveCount(0);

    const samples = await scrollInSteps(page);
    // The page really scrolled, to its end.
    expect(samples[samples.length - 1]?.scrollY ?? 0).toBeGreaterThan(viewport.height);
    expectNoMovement(samples);
  });
}

// While editing, a selected panel's inspector floats over the panels in a drawer: the panels keep
// the canvas' width, the drawer sticks under the toolbar while the page scrolls, and Escape
// closes it with focus back on the panel.
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 900, height: 720 },
]) {
  test(`${viewport.width}x${viewport.height}, editing: the inspector's drawer floats over the panels and sticks under the toolbar`, async ({
    page,
    world,
  }) => {
    const id = await longDashboard(world.sourceId);
    await page.setViewportSize(viewport);
    await signInOwner(page);
    await page.goto(`/dashboards/${id}`);
    await expect(page.getByRole("group", { name: "Sales 1", exact: true })).toBeVisible();
    await startEditing(page);
    const grid = page.locator(".dash-canvas__main");
    const closed = await grid.evaluate((element) => element.getBoundingClientRect().width);
    const card = page.locator('[data-panel-id="p1"]');
    await card.locator(".panel-card__body").click();
    await expect(card).toHaveAttribute("aria-current", "true");
    const drawer = page.locator(".dash-inspector");
    await expect(drawer).toBeVisible();
    const open = await grid.evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.abs(open - closed)).toBeLessThanOrEqual(0.5);

    const samples = await scrollInSteps(page);
    expectNoMovement(samples);

    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(card).not.toHaveAttribute("aria-current", "true");
    await expect(
      card.getByRole("button", { name: t("dashboards.panel.menuNamed", { title: "Sales 1" }) }),
    ).toBeFocused();
  });
}
