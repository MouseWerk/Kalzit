import { expect, type Locator, type Page } from "@playwright/test";
import { LAST_DATASOURCE_KEY } from "../../src/features/explore/lastSource";
import { type Language, t } from "./i18n";

/**
 * Replaces the text of the query editor inside `scope`. Waits for CodeMirror (it loads after
 * the page) and enters the text in one go, like a paste. No Escape afterwards: inside a dialog
 * it would close the dialog when no suggestion list is open.
 */
export async function fillQuery(scope: Page | Locator, text: string): Promise<void> {
  const editor = scope.locator(".cm-content").first();
  await expect(editor).toBeVisible();
  await editor.click();
  const page = "page" in scope ? scope.page() : scope;
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
  await expect(editor).toHaveText(text);
}

/**
 * Picks an action from a panel's menu: `action` is the i18n key of the action's accessible name
 * ("dashboards.panel.editNamed"), which names the panel by its title.
 */
export async function panelAction(
  page: Page,
  title: string,
  action: string,
  language: Language = "en",
): Promise<void> {
  const panel = page.getByRole("article", { name: title, exact: true });
  // While viewing, a panel's actions show once the pointer is on the panel, as for a person.
  await panel.getByRole("heading", { level: 2 }).first().hover();
  await panel
    .getByRole("button", { name: t("dashboards.panel.menuNamed", { title }, language) })
    .click();
  await page.getByRole("menuitem", { name: t(action, { title }, language) }).click();
}

/**
 * Runs a toolbar action that is a button on wide screens and an entry of the overflow menu on a
 * phone: `key` is the i18n key of both names ("dashboards.edit", "dashboards.settings").
 */
export async function toolbarButton(page: Page, key: string, language: Language = "en") {
  const button = page.getByRole("button", { name: t(key, {}, language), exact: true }).first();
  const more = page.getByRole("button", { name: t("toolbar.more", {}, language), exact: true });
  // The toolbar comes with the dashboard: wait until it shows one of the two before deciding,
  // or a check right after the page opens finds neither and takes the phone's way.
  await expect(button.or(more).filter({ visible: true }).first()).toBeVisible();
  if (await button.isVisible()) {
    await button.click();
  } else {
    await more.click();
    await page.getByRole("menuitem", { name: t(key, {}, language), exact: true }).click();
  }
}

/** Starts edit mode: the Edit button on wide screens, the overflow menu on a phone. */
export async function startEditing(page: Page, language: Language = "en"): Promise<void> {
  await toolbarButton(page, "dashboards.edit", language);
  await expect(
    page.getByRole("button", { name: t("dashboards.save", {}, language) }),
  ).toBeVisible();
}

/**
 * Adds a panel while editing: the toolbar's Add popover on wide screens (any visualization), the
 * overflow menu on a phone, where the toolbar has no Add button.
 */
export async function addPanel(page: Page, language: Language = "en"): Promise<void> {
  const add = page.getByRole("button", { name: t("toolbar.add", {}, language), exact: true });
  if (await add.isVisible()) {
    await add.click();
    await page
      .getByRole("dialog", { name: t("toolbar.add", {}, language) })
      .getByRole("button", { name: t("toolbar.add.all", {}, language), exact: true })
      .click();
  } else {
    await page.getByRole("button", { name: t("toolbar.more", {}, language), exact: true }).click();
    await page.getByRole("menuitem", { name: t("dashboards.addPanel", {}, language) }).click();
  }
}

/**
 * Makes Explore open with `sourceId` when it is next reached within the app (it reads the last
 * picked source on mount). Otherwise it opens the newest source, which may be one another worker
 * just made, and asks for that source's schema; one on a port nothing listens on answers 502.
 */
export async function preferExploreSource(page: Page, sourceId: string): Promise<void> {
  await page.evaluate(([key, id]) => window.localStorage.setItem(key, id), [
    LAST_DATASOURCE_KEY,
    sourceId,
  ] as const);
}
