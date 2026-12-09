import type { Page } from "@playwright/test";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, signInOwner, test } from "./support/test";

/**
 * The regional format (owner decision 2026-12-05): dates and times are written in it, apart from
 * the UI language. The English UI here writes the sessions on the account page in the chosen
 * format; the organization's default applies to everyone without a choice of their own. Both
 * tests read the organization's default, so they run one after the other.
 */
test.describe.configure({ mode: "serial" });

const ISO = /\b20\d\d-\d\d-\d\d \d\d:\d\d\b/;
const GERMAN = /\b\d\d\.\d\d\.20\d\d, \d\d:\d\d\b/;
const US = /\b[A-Z][a-z]{2} \d{1,2}, 20\d\d, \d{1,2}:\d\d [AP]M\b/;

const choice = (format: string, example: string) =>
  t(`settings.regionalFormat.${format}`, { example });
const personal = (page: Page) => page.getByLabel(t("shell.preferences.regionalFormat"));
const sessions = (page: Page) => page.getByRole("list", { name: t("admin.account.sessions") });
/** The notice of an organization's regional format once its save has answered. */
const saved = t("admin.settings.saved", {
  name: t("admin.settings.appearance.regional_format.label"),
});

test("a person's regional format writes every date, apart from the language", async ({ page }) => {
  await signInOwner(page);
  await page.goto("/account");
  // The browser of the tests is American: like the browser, an English UI writes US dates.
  await expect(sessions(page)).toContainText(US);

  await selectOption(personal(page), { label: choice("iso", "2026-12-05 14:30") });
  await expect(page.getByText(t("shell.preferences.saved.regionalFormat"))).toBeVisible();
  await expect(sessions(page)).toContainText(ISO);
  await expect(sessions(page)).not.toContainText(US);

  // Undo takes it back at once.
  await page.getByRole("button", { name: t("common.undo") }).click();
  await expect(sessions(page)).toContainText(US);

  await selectOption(personal(page), { label: choice("de", "05.12.2026, 14:30") });
  await expect(sessions(page)).toContainText(GERMAN);
  // The text around the dates stays English.
  await expect(sessions(page)).toContainText(t("admin.account.thisBrowser"));

  // It follows the person to the next page load.
  await page.reload();
  await expect(sessions(page)).toContainText(GERMAN);
  await selectOption(personal(page), {
    label: t("shell.preferences.default", {
      value: choice("browser", "12/05/2026, 02:30 PM"),
    }),
  });
  await expect(sessions(page)).toContainText(US);
});

test("an organization's default applies to everyone without a choice", async ({ page }) => {
  await signInOwner(page);
  await page.goto("/settings/organization");
  const row = page.getByLabel(t("admin.settings.appearance.regional_format.label"));
  await selectOption(row, { label: choice("en-GB", "05/12/2026, 14:30") });
  // The change applies with its save; a page load before the save has answered may cancel it.
  await expect(page.getByText(saved)).toBeVisible();

  try {
    await page.goto("/account");
    await expect(personal(page)).toContainText(
      t("shell.preferences.default", { value: choice("en-GB", "05/12/2026, 14:30") }),
    );
    // British, as the sessions' medium dates write it: 8 Dec 2026, 09:30.
    await expect(sessions(page)).toContainText(/\b\d{1,2} [A-Z][a-z]{2} 20\d\d, \d\d:\d\d\b/);
  } finally {
    await page.goto("/settings/organization");
    await selectOption(page.getByLabel(t("admin.settings.appearance.regional_format.label")), {
      label: t("settings.inherit"),
    });
    await expect(page.getByText(saved)).toBeVisible();
  }
});
