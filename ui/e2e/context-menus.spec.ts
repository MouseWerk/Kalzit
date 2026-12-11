import type { Locator, Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { BINARY as PLUGIN_BINARY, publisherKey, testPluginPackage } from "./support/plugin";
import { expect, signInOwner, test, type World } from "./support/test";

// Kalzit's own context menus (board ContextMenus086): a right click, a long press on touch,
// Shift+F10 and the menu key open the kit's menu at the pointer, the finger or the focus, on a
// panel, a graph node and an entry of the graph's table. Shift and a right click leave the
// browser's menu.

const STEP_MS = 15_000;
const PANEL = "Umsatz";

/** A dashboard with one time series panel on the fixture database. */
async function seedPanel(world: World): Promise<string> {
  const owner = await Api.owner();
  try {
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Kontextmenü"),
      timeRange: { from: "now-6h", to: "now" },
      variables: [],
      panels: [
        {
          id: "p1",
          type: "timeseries",
          title: PANEL,
          grid: { x: 0, y: 0, w: 12, h: 8 },
          targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
        },
      ],
    });
  } finally {
    await owner.dispose();
  }
}

/** The context menu of a thing, by its name and kind ("Umsatz, Panel · Time series"). */
function contextMenu(page: Page, name: string): Locator {
  return page.getByRole("menu", { name: new RegExp(`^${name}, `) });
}

/** A finger resting on a point for `ms`, through the browser's touch input. */
async function longPress(page: Page, x: number, y: number, ms = 700): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.describe("a panel's context menu", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("opens at a right click with the entries of its menu, and Shift leaves the browser's", async ({
    page,
    world,
  }) => {
    const dashboardId = await seedPanel(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`);
    const panel = page.getByRole("article", { name: PANEL, exact: true });
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    const at = { x: (box?.x ?? 0) + 120, y: (box?.y ?? 0) + 120 };

    // Shift and a right click: the browser's menu (which Playwright cannot see), not Kalzit's.
    await page.keyboard.down("Shift");
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.keyboard.up("Shift");
    await expect(contextMenu(page, PANEL)).toHaveCount(0);

    await page.mouse.click(at.x, at.y, { button: "right" });
    const menu = contextMenu(page, PANEL);
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAccessibleName(
      `${PANEL}, ${t("contextMenu.kind.panel", { type: t("dashboards.panels.timeseries") })}`,
    );
    // Its top left corner 2 px from the pointer, inside the window.
    const frame = await menu.boundingBox();
    expect(Math.abs((frame?.x ?? 0) - (at.x + 2))).toBeLessThanOrEqual(1);
    expect(Math.abs((frame?.y ?? 0) - (at.y + 2))).toBeLessThanOrEqual(1);
    // The same entries as "…", in groups, with their keys; the first has the focus.
    const open = menu.getByRole("group", { name: t("dashboards.panel.group.open") });
    const viewItem = open.getByRole("menuitem", {
      name: t("dashboardTools.view.panelNamed", { title: PANEL }),
    });
    await expect(viewItem).toBeFocused();
    await expect(viewItem).toHaveAttribute("aria-keyshortcuts", "V");
    await expect(
      open.getByRole("menuitem", { name: t("dashboards.panel.inspectNamed", { title: PANEL }) }),
    ).toHaveAttribute("aria-keyshortcuts", "I");
    // A right click in the menu does nothing; Escape closes it.
    await viewItem.click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    // The focus comes back to the panel's "…".
    await expect(
      panel.getByRole("button", { name: t("dashboards.panel.menuNamed", { title: PANEL }) }),
    ).toBeFocused();

    // A right click elsewhere closes it; choosing an entry runs it.
    await page.mouse.click(at.x, at.y, { button: "right" });
    await expect(menu).toBeVisible();
    await menu
      .getByRole("menuitem", { name: t("dashboards.panel.inspectNamed", { title: PANEL }) })
      .click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("opens from Shift+F10 and the menu key at the focus, and moves by keys", async ({
    page,
    world,
  }) => {
    const dashboardId = await seedPanel(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`);
    const panel = page.getByRole("article", { name: PANEL, exact: true });
    const more = panel.getByRole("button", {
      name: t("dashboards.panel.menuNamed", { title: PANEL }),
    });
    await more.focus();
    await page.keyboard.press("Shift+F10");
    const menu = contextMenu(page, PANEL);
    await expect(menu).toBeVisible();
    // Under the focused element.
    const button = await more.boundingBox();
    const frame = await menu.boundingBox();
    expect(frame?.y ?? 0).toBeGreaterThan((button?.y ?? 0) + (button?.height ?? 0) - 1);
    // A letter jumps to the next entry starting with it; Enter chooses.
    await page.keyboard.press("i");
    await expect(
      menu.getByRole("menuitem", { name: t("dashboards.panel.inspectNamed", { title: PANEL }) }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();

    // The keyboard's menu key: one menu, Kalzit's (the browser's own event that follows the key
    // is swallowed).
    await page.keyboard.press("ContextMenu");
    await expect(menu).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(1);
    await page.keyboard.press("Escape");

    // V shows the panel under the pointer alone, V again goes back; I inspects it.
    await panel.hover();
    await page.keyboard.press("v");
    await expect(page).toHaveURL(/viewPanel=p1/);
    // The panel is shown alone once its title heads the row, not only once the address changed.
    await expect(page.getByRole("heading", { level: 1, name: PANEL, exact: true })).toBeVisible();
    await page.keyboard.press("v");
    await expect(page).not.toHaveURL(/viewPanel=/);
    await panel.hover();
    await page.keyboard.press("i");
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });

    test("opens from a long press, above the finger, with rows for it", async ({ page, world }) => {
      const dashboardId = await seedPanel(world);
      await signInOwner(page, "en");
      await page.goto(`/dashboards/${dashboardId}`);
      const panel = page.getByRole("article", { name: PANEL, exact: true });
      // On the panel's title: the chart's first drawing gives way to the real one once that has
      // loaded, and a press on what goes away opens nothing.
      const head = panel.getByRole("heading", { name: PANEL });
      await expect(head).toBeVisible();
      const box = await head.boundingBox();
      const at = { x: (box?.x ?? 0) + 10, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 };
      // Lifted early: nothing.
      await longPress(page, at.x, at.y, 200);
      await expect(contextMenu(page, PANEL)).toHaveCount(0);

      await longPress(page, at.x, at.y);
      const menu = contextMenu(page, PANEL);
      await expect(menu).toBeVisible();
      await expect(menu).toHaveAttribute("data-via", "touch");
      const item = menu.getByRole("menuitem").first();
      expect((await item.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      // Not under the finger: it opens above it, or below it where the room above is short.
      const frame = await menu.boundingBox();
      const top = frame?.y ?? 0;
      const bottom = top + (frame?.height ?? 0);
      expect(bottom <= at.y - 11 || top >= at.y + 11).toBe(true);
      // Only one menu: the browser's own long-press menu event is swallowed.
      await expect(page.getByRole("menu")).toHaveCount(1);
    });
  });
});

/**
 * A graph from the test plugin (`a` KNOWS `b`), so this runs without a graph database on both
 * systems (as the ELK spec in graph.spec.ts).
 */
async function seedGraph(title: string): Promise<string> {
  const id = `dev.e2etest.ctx${Math.random().toString(36).slice(2, 8)}`;
  const owner = await Api.owner();
  try {
    const key = publisherKey();
    const trusted = await owner.context.post("/api/admin/plugin-keys", {
      data: { name: unique("Context menu publisher"), publicKey: key.publicKey },
    });
    expect(trusted.ok(), await trusted.text()).toBe(true);
    const host = (await (await owner.context.get("/api/admin/plugin-host")).json()) as {
      landlockAvailable?: boolean;
    };
    if (process.platform === "linux" && host.landlockAvailable === false) {
      await owner.context.patch("/api/admin/plugin-host", { data: { allowWithoutLandlock: true } });
    }
    const installed = await owner.context.post("/api/admin/plugins", {
      headers: { "Content-Type": "application/zip" },
      data: testPluginPackage({ id, name: "E2E context graph" }, key),
    });
    expect(installed.ok(), await installed.text()).toBe(true);
    for (const [step, data] of [
      ["approve", { version: "1.0.0" }],
      ["enable", undefined],
    ] as const) {
      const answer = await owner.context.post(
        `/api/admin/plugins/${id}/${step}`,
        data === undefined ? {} : { data },
      );
      expect(answer.ok(), await answer.text()).toBe(true);
    }
    const sourceId = await owner.createSource(unique("Graph (plugin, menus)"), id, {
      host: "graph.example.test",
    });
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Kontextmenü Graph"),
      timeRange: { from: "now-6h", to: "now" },
      panels: [
        {
          id: "g",
          type: "network",
          title,
          grid: { x: 0, y: 0, w: 24, h: 12 },
          targets: [{ refId: "A", datasourceId: sourceId, query: { do: "graph" } }],
        },
      ],
    });
  } finally {
    await owner.dispose();
  }
}

/** Where a node is drawn on the page, once the layout rests (as in graph.spec.ts). */
async function drawnNode(scope: Locator, caption: string): Promise<{ x: number; y: number }> {
  const canvas = scope.locator(".graph__canvas");
  let last: { x: number; y: number } | null = null;
  for (let tries = 0; tries < 60; tries++) {
    const now = await canvas.evaluate(
      (element, name) =>
        (
          element as HTMLElement & {
            kalzitNodePosition?: (caption: string) => { x: number; y: number } | null;
          }
        ).kalzitNodePosition?.(name) ?? null,
      caption,
    );
    if (
      now !== null &&
      last !== null &&
      Math.abs(now.x - last.x) + Math.abs(now.y - last.y) < 0.5
    ) {
      return now;
    }
    last = now;
    await scope.page().waitForTimeout(250);
  }
  throw new Error(`${caption} is not drawn`);
}

/** The first of the nodes whose drawn point is the drawing's own, not a control over it. */
async function reachableNode(
  scope: Locator,
  captions: readonly string[],
): Promise<{ name: string; at: { x: number; y: number } }> {
  for (const name of captions) {
    const at = await drawnNode(scope, name);
    const onDrawing = await scope
      .page()
      .evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest(".graph__canvas") != null,
        at,
      );
    if (onDrawing) {
      return { name, at };
    }
  }
  throw new Error(`none of ${captions.join(", ")} can be reached on the drawing`);
}

/** Software WebGL's performance note while Sigma reads its picking buffer (graph.spec.ts). */
const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.describe("a graph node's context menu", () => {
  test.use({ viewport: { width: 1440, height: 1000 }, hasTouch: true });

  test.beforeEach(({ consoleGuard }) => {
    for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
  });

  test("opens on a node and on a row of the table by right click, long press and keys", async ({
    page,
  }) => {
    test.skip(
      PLUGIN_BINARY === "",
      "KALZIT_E2E_PLUGIN_BINARY is not set: the test plugin was not built",
    );
    const title = "Netz";
    const dashboardId = await seedGraph(title);
    await page.addInitScript(() => {
      (window as { __kalzitTestHooks?: boolean }).__kalzitTestHooks = true;
    });
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = page.getByRole("article", { name: title, exact: true });
    const drawing = panel.getByRole("application", { name: title, exact: true });
    const noWebgl = panel.getByText(t("graph.notice.noWebgl"), { exact: true });
    // The plugin's process starts with the first query.
    await expect(drawing.or(noWebgl)).toBeVisible({ timeout: 30_000 });
    test.skip(await noWebgl.isVisible(), "this browser cannot draw graphs");

    // Right click on node a: its menu, the node's name over its kind; with Shift as well (the
    // canvas never shows the browser's menu).
    // The node not covered by the overview map in the corner (two nodes spread to the edges).
    const { name, at: a } = await reachableNode(panel, ["a", "b"]);
    await page.keyboard.down("Shift");
    await page.mouse.click(a.x, a.y, { button: "right" });
    await page.keyboard.up("Shift");
    const menu = contextMenu(page, name);
    await expect(menu).toBeVisible({ timeout: STEP_MS });
    await expect(menu).toHaveAttribute("data-via", "pointer");
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // A long press on the node opens the same menu for the finger.
    await longPress(page, a.x, a.y);
    await expect(menu).toBeVisible({ timeout: STEP_MS });
    await expect(menu).toHaveAttribute("data-via", "touch");
    await expect(page.getByRole("menu")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Shift+F10 on the canvas: the menu of the focused node (the canvas itself without one).
    await drawing.focus();
    await page.keyboard.press("Shift+F10");
    const atFocus = page.getByRole("menu");
    await expect(atFocus).toBeVisible({ timeout: STEP_MS });
    await expect(atFocus).toHaveAttribute("data-via", "keyboard");
    await page.keyboard.press("Escape");
    await expect(atFocus).toHaveCount(0);

    // The table: an entry of the list has the node's menu by right click and from its cells.
    const views = panel.getByRole("group", { name: t("graph.view.label"), exact: true });
    await views.getByRole("button", { name: t("graph.view.table"), exact: true }).click();
    const nodes = panel.getByRole("table", {
      name: t("graph.table.nodes", { title, count: 2 }),
      exact: true,
    });
    await expect(nodes).toBeVisible({ timeout: STEP_MS });
    const nameCell = page.getByRole("rowheader", { name, exact: true });
    const row = nodes.getByRole("row").filter({ has: nameCell });
    const cell = row.getByRole("cell", { name: "Person", exact: true });
    await cell.click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    // A long press on the row: its node's menu only, not the panel's as well.
    const place = await cell.boundingBox();
    await longPress(page, (place?.x ?? 0) + 8, (place?.y ?? 0) + 8);
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("data-via", "touch");
    await expect(page.getByRole("menu")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    // The header of the table is no entry: no node's menu there, the panel's own instead.
    await nodes.getByRole("columnheader", { name: t("graph.table.name") }).click({
      button: "right",
    });
    const panelMenu = contextMenu(page, title);
    await expect(panelMenu).toBeVisible();
    await expect(menu).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(panelMenu).toHaveCount(0);
    // Shift+F10 on a control of the row opens its menu under the row.
    await row.getByRole("button").first().focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("data-via", "keyboard");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });
});
