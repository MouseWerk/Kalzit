import type { Locator, Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test, type World } from "./support/test";

// A panel edited from the dashboard's normal view (board ContextMenus086, D11 to D13): the
// panel's context menu (a right click, Shift+F10, the menu key, a long press) and E open the
// editor without edit mode; Save stores the panel alone as a new version and leads back to the
// view, with Undo; leaving with a change asks first.

const PANEL = "Umsatz";

async function seed(world: World): Promise<string> {
  const owner = await Api.owner();
  try {
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Aus der Ansicht"),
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

function contextMenu(page: Page, name: string): Locator {
  return page.getByRole("menu", { name: new RegExp(`^${name}, `) });
}

const editItem = (menu: Locator, title: string) =>
  menu.getByRole("menuitem", { name: t("dashboards.panel.editNamed", { title }) });

const editorOf = (page: Page) => page.getByRole("region", { name: t("dashboards.editor.title") });

async function retitle(page: Page, title: string) {
  const field = editorOf(page).getByRole("textbox", { name: t("dashboards.editor.panelTitle") });
  await field.fill(title);
}

test.describe("editing a panel from the normal view", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a right click opens the editor; Save stores the panel and Undo takes it back", {
    tag: "@smoke",
  }, async ({ page, world }) => {
    const dashboardId = await seed(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`);
    const panel = page.getByRole("article", { name: PANEL, exact: true });
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    await page.mouse.click((box?.x ?? 0) + 120, (box?.y ?? 0) + 120, { button: "right" });
    const menu = contextMenu(page, PANEL);
    await expect(editItem(menu, PANEL)).toHaveAttribute("aria-keyshortcuts", "E");
    await editItem(menu, PANEL).click();

    await expect(page).toHaveURL(/\/panels\/p1\/edit\?.*origin=view/);
    const editor = editorOf(page);
    await expect(editor).toBeVisible();
    // No Apply and no edit mode; Save waits for a change.
    await expect(editor.getByRole("button", { name: t("dashboards.editor.apply") })).toHaveCount(0);
    const save = editor.getByRole("button", {
      name: t("dashboards.editor.saveFromView"),
      exact: true,
    });
    await expect(save).toBeDisabled();
    await retitle(page, "Umsatz heute");
    await save.click();

    await expect(page).toHaveURL(new RegExp(`/dashboards/${dashboardId}(\\?|$)`));
    await expect(page.getByRole("article", { name: "Umsatz heute", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: t("dashboards.doneEditing") })).toHaveCount(0);
    const toast = page.locator(".toast").filter({
      hasText: t("dashboards.editor.savedPanel", { title: "Umsatz heute", version: "2" }),
    });
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: t("common.undo") }).click();
    await expect(page.getByRole("article", { name: PANEL, exact: true })).toBeVisible();

    const owner = await Api.owner();
    try {
      const stored = (await (
        await owner.context.get(`/api/orgs/${owner.orgId}/dashboards/${dashboardId}`)
      ).json()) as {
        version: number;
        model: { panels: { title: string }[] };
      };
      expect(stored.version).toBe(3);
      expect(stored.model.panels[0]?.title).toBe(PANEL);
    } finally {
      await owner.dispose();
    }
  });

  test("Shift+F10, the menu key and E reach it; leaving with a change asks first", async ({
    page,
    world,
  }) => {
    const dashboardId = await seed(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`);
    const panel = page.getByRole("article", { name: PANEL, exact: true });
    const more = panel.getByRole("button", {
      name: t("dashboards.panel.menuNamed", { title: PANEL }),
    });
    await more.focus();
    await page.keyboard.press("Shift+F10");
    const menu = contextMenu(page, PANEL);
    await expect(editItem(menu, PANEL)).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ContextMenu");
    // A letter jumps to Edit; Enter chooses it.
    await page.keyboard.press("e");
    await expect(editItem(menu, PANEL)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // E on the panel with the focus opens the editor as well.
    await more.focus();
    await page.keyboard.press("e");
    await expect(page).toHaveURL(/\/panels\/p1\/edit\?.*origin=view/);
    await retitle(page, "Umsatz morgen");
    await editorOf(page).getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("Escape");
    const ask = page.getByRole("dialog", {
      name: t("panelSave.leave.title", { title: "Umsatz morgen" }),
    });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: t("dashboards.editor.discard") }).click();
    await expect(page).toHaveURL(new RegExp(`/dashboards/${dashboardId}(\\?|$)`));
    await expect(panel).toBeVisible();
  });

  test("kiosk mode keeps the browser's menu and offers no editing", async ({ page, world }) => {
    const dashboardId = await seed(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}?kiosk=kiosk`);
    const panel = page.getByRole("article", { name: PANEL, exact: true });
    await expect(panel).toBeVisible();
    // The page leaves the right click to the browser: the event is not prevented.
    const prevented = await panel.evaluate((node) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(false);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await panel.focus();
    await page.keyboard.press("e");
    await expect(page).toHaveURL(new RegExp(`/dashboards/${dashboardId}\\?kiosk`));
    await expect(editorOf(page)).toHaveCount(0);
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });

    test("a long press offers Edit", async ({ page, world }) => {
      const dashboardId = await seed(world);
      await signInOwner(page, "en");
      await page.goto(`/dashboards/${dashboardId}`);
      const panel = page.getByRole("article", { name: PANEL, exact: true });
      // On the panel's title: the chart's first drawing gives way to the real one once that has
      // loaded, and a press on what goes away opens nothing.
      const head = panel.getByRole("heading", { name: PANEL });
      await expect(head).toBeVisible();
      const box = await head.boundingBox();
      const cdp = await page.context().newCDPSession(page);
      const at = { x: (box?.x ?? 0) + 10, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await page.waitForTimeout(700);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();
      const menu = contextMenu(page, PANEL);
      await expect(menu).toHaveAttribute("data-via", "touch");
      await editItem(menu, PANEL).click();
      await expect(page).toHaveURL(/\/panels\/p1\/edit\?.*origin=view/);
    });
  });
});
