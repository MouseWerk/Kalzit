import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";

// Verwaltung > Ausgehende Verbindungen (board Network086) against the real server: a fresh
// installation has the built-in profiles Direkt and Standard; the editor of a new profile opens
// and goes back without saving anything.

test.use({ viewport: { width: 1440, height: 900 } });

test("lists the built-in profiles and opens a new one's editor", { tag: "@smoke" }, async ({
  page,
}) => {
  await signInOwner(page, "en");
  await page.goto("/admin/server/outbound");
  const profiles = page.getByRole("list", { name: t("serverAdmin.outbound.profiles") });
  const rows = profiles.getByRole("listitem");
  await expect(rows.first()).toContainText(t("serverAdmin.outbound.direct"));
  await expect(rows.first()).toContainText(t("serverAdmin.outbound.fixed"));
  await expect(
    profiles.getByRole("listitem").filter({ hasText: t("serverAdmin.outbound.standard") }),
  ).toHaveCount(1);
  // Direct has no actions; Standard is edited but never deleted.
  await expect(rows.first().getByRole("button")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: t("serverAdmin.outbound.routing") }),
  ).toBeVisible();

  await page.getByRole("button", { name: t("serverAdmin.outbound.add") }).click();
  const form = page.getByRole("form", { name: t("serverAdmin.outbound.newProfile") });
  await expect(form).toBeVisible();
  await expect(
    form.getByRole("textbox", { name: t("serverAdmin.outbound.proxyUrl") }),
  ).toBeVisible();
  await expect(form.getByText(t("serverAdmin.outbound.noChanges"))).toBeVisible();

  // Back without a change: nothing is saved, the list is as before.
  await page.getByRole("button", { name: t("serverAdmin.outbound.back") }).click();
  await expect(form).toHaveCount(0);
  await expect(profiles).toBeVisible();
  await expect(rows.first()).toContainText(t("serverAdmin.outbound.direct"));
});
