import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signIn, signInOwner, test } from "./support/test";

// The frame of Konto and Verwaltung (board SettingsRedesign2, step 1): one entry, the level
// switch, the section list by rights, and the earlier addresses leading to the new ones.

test("Verwaltung: level switch, sections by rights and earlier addresses", {
  tag: "@smoke",
}, async ({ page, browser }) => {
  await signInOwner(page);

  // An earlier address leads to the new one and keeps the setting it pointed to.
  await page.goto("/settings/network#server.public_url");
  await expect(page).toHaveURL(/\/admin\/server\/network#server\.public_url$/);
  const list = page.getByRole("navigation", { name: t("settings.frame.adminNav") });
  await expect(
    list.getByRole("link", { name: t("settings.section.network.label"), exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#settings-section-title")).toBeVisible();

  // The switch opens the organization's level; its groups replace the server's.
  const levels = list.getByRole("radiogroup", { name: t("settings.frame.level.label") });
  await levels.getByRole("radio", { name: t("settings.frame.level.org") }).click();
  await expect(page).toHaveURL(/\/admin\/org\/[\w-]+$/);
  await expect(list.getByText(t("settings.frame.group.orgPeople"))).toBeVisible();
  await expect(list.getByRole("link", { name: t("admin.users.title"), exact: true })).toHaveCount(
    0,
  );

  // An earlier administration address and the account's.
  await page.goto("/admin/members");
  await expect(page).toHaveURL(/\/admin\/org\/members$/);
  await page.goto("/settings/profile");
  await expect(page).toHaveURL(/\/account\/profile$/);
  await expect(
    page.getByRole("navigation", { name: t("settings.frame.accountNav") }),
  ).toBeVisible();

  // A viewer sees no Verwaltung and no server section, only Konto.
  const owner = await Api.owner();
  const viewer = await owner.createMember(unique("Vera Frame"), "viewer");
  await owner.dispose();
  const context = await browser.newContext();
  const other = await context.newPage();
  try {
    await signIn(other, viewer.email, viewer.password);
    const nav = other.getByRole("navigation", { name: t("nav.label") });
    await expect(nav.getByRole("link", { name: t("admin.nav"), exact: true })).toHaveCount(0);
    await other.goto("/admin/server/network");
    await expect(other.getByText(t("admin.forbidden.title"))).toBeVisible();
    await other.goto("/settings");
    await expect(other).toHaveURL(/\/account\/profile$/);
    const account = other.getByRole("navigation", { name: t("settings.frame.accountNav") });
    await expect(
      account.getByRole("link", { name: t("settings.section.profile.label"), exact: true }),
    ).toBeVisible();
    await expect(account.getByRole("radiogroup")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
