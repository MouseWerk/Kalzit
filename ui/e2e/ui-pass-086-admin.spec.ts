import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";

/**
 * Verwaltung in the 0.8.6 UI pass (docs/quality/ui/ui-pass-086.md, batch C): Mitglieder on a
 * phone (UIP-4), one row menu on Benutzer (UIP-16), the Audit-Log's date field and readable
 * entries (UIP-6, UIP-7) and the rights list's "Why?" buttons (UIP-39).
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test.describe("Verwaltung on a phone", () => {
  test.use({ viewport: { width: 360, height: 900 } });

  test("Mitglieder stacks each person instead of running off the screen", async ({ page }) => {
    const owner = await Api.owner();
    const member = await owner.createMember(unique("Pia Phone"), "editor");
    await signInOwner(page);
    await page.goto("/admin/org/members");
    const role = page.getByLabel(t("admin.members.roleOf", { name: member.name }));
    await expect(role).toBeVisible();
    // The role select is whole in the window, and nothing scrolls sideways.
    await expect(role).toBeInViewport({ ratio: 1 });
    const widths = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      window: document.documentElement.clientWidth,
    }));
    expect(widths.page).toBeLessThanOrEqual(widths.window);
    const table = page.getByRole("table", { name: t("admin.members.cardTitle") });
    const overflow = await table.evaluate((element) => {
      const scroller = element.parentElement as HTMLElement;
      return scroller.scrollWidth - scroller.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
    // The row's "..." stays in its head, beside the name.
    const row = page.getByRole("row").filter({ hasText: member.name });
    const more = row.getByRole("button", {
      name: t("admin.members.moreFor", { name: member.name }),
    });
    await expect(more).toBeInViewport({ ratio: 1 });
    const nameBox = await row.getByText(member.name, { exact: true }).boundingBox();
    const moreBox = await more.boundingBox();
    expect(nameBox).not.toBeNull();
    expect(moreBox).not.toBeNull();
    if (nameBox !== null && moreBox !== null) {
      expect(moreBox.y).toBeLessThan(nameBox.y + nameBox.height);
    }
  });
});

test("Benutzer keeps a row's actions in one menu and confirms a lock", async ({ page }) => {
  const owner = await Api.owner();
  const member = await owner.createMember(unique("Lina Lock"), "viewer");
  await signInOwner(page);
  await page.goto("/admin/server/users");
  await page.getByLabel(t("admin.users.search")).fill(member.name);
  const list = page.getByRole("list", { name: t("admin.users.title") });
  const row = list.getByRole("listitem").filter({ hasText: member.name });
  await expect(row).toHaveCount(1);
  // No checkbox beside the name changes rights with one click.
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  await row.getByRole("button", { name: t("admin.users.moreFor", { name: member.name }) }).click();
  await page.getByRole("menuitem", { name: t("admin.users.lockAsk") }).click();
  const dialog = page.getByRole("dialog", { name: t("admin.users.lockTitle") });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: t("admin.common.cancel") }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByText(t("admin.users.lockedLabel"))).toHaveCount(0);
});

test("the Audit-Log names what changed and takes days in the app's own field", async ({ page }) => {
  const owner = await Api.owner();
  await owner.createTeam(unique("Audit Team"), []);
  await signInOwner(page);
  await page.goto("/admin/org/audit");
  const events = page.getByRole("list", { name: t("admin.audit.events") });
  await expect(events.getByRole("listitem").first()).toBeVisible();
  // Ids stand only under "Details", never in the readable lines.
  const shown = await events.evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    for (const details of copy.querySelectorAll("details")) {
      details.remove();
    }
    return copy.textContent ?? "";
  });
  expect(shown).not.toMatch(UUID);
  expect(shown).not.toContain("null");
  const filters = page.getByRole("search", { name: t("admin.audit.filters") });
  const from = filters.getByLabel(t("admin.audit.from"), { exact: true });
  await expect(from).not.toHaveAttribute("type", "date");
  await filters.getByRole("button", { name: t("serverAdmin.audit.pickFrom") }).click();
  const calendar = filters.getByRole("table", {
    name: new RegExp(`^${t("serverAdmin.audit.pickFrom")}`),
  });
  await expect(calendar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await from.fill("2026-02-30");
  await expect(filters.getByText(t("serverAdmin.audit.dateInvalid"))).toBeVisible();
});

for (const width of [360, 1280]) {
  test(`the rights list lines up every "Why?" at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signInOwner(page);
    await page.goto("/account/profile");
    const list = page.getByRole("list", { name: t("admin.account.permissions") });
    // The visible text is "Why?"; the accessible name names the right.
    const why = list.locator("button", { hasText: t("admin.why.button") });
    await expect(why.first()).toBeVisible();
    const rights = await why.evaluateAll((all) =>
      all.map((button) => Math.round(button.getBoundingClientRect().right)),
    );
    expect(rights.length).toBeGreaterThan(5);
    // One column: every button ends at the same place.
    expect(new Set(rights).size).toBe(1);
  });
}
