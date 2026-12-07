import type { Locator, Page } from "@playwright/test";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, signInOwner, test } from "./support/test";

/**
 * Notifications (board Toast.dc.html): one stack at the bottom of the content area, every toast
 * the same width; a confirmation with Undo leaves after its time, an error stays, Undo reverts
 * the change, Escape dismisses the toast that has the focus. Driven by a setting that applies at
 * once with Undo (the first day of the week), with the clock under the test's control.
 */

/** UNDO_TOAST_MS in src/lib/toasts.ts. */
const UNDO_TOAST_MS = 10_000;

const weekStart = (page: Page) => page.getByLabel(t("shell.preferences.weekStart"));

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("not visible");
  return found;
}

/** Waits until the element's own animations (and its parts') have finished. */
async function settled(locator: Locator): Promise<void> {
  await locator.evaluate((element) =>
    Promise.all(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    ).then(() => undefined),
  );
}

test("toasts stack over the content, time out, undo and close with Escape", async ({
  page,
  consoleGuard,
}) => {
  // The failed save below is answered with 500 on purpose: the browser logs it.
  consoleGuard.allow(
    /^error: Failed to load resource: the server responded with a status of 500 .*\/api\/me\/preferences/,
  );
  await signInOwner(page);
  await page.clock.install();
  await page.goto("/account");
  const status = page.getByRole("status", { name: t("shell.toast.region") });
  const errors = page.getByRole("alert", { name: t("shell.toast.errors") });
  const saved = t("shell.preferences.saved.weekStart");

  try {
    // A change applies at once and offers Undo.
    await selectOption(weekStart(page), { label: t("shell.preferences.week.sunday") });
    const undoToast = status.locator(".toast", { hasText: saved });
    await expect(undoToast).toBeVisible();
    await expect(undoToast.getByRole("button", { name: t("common.undo") })).toBeVisible();

    // A failed change stacks its error above it, at the same width, over the content's middle.
    await page.route(
      "**/api/me/preferences",
      (route) =>
        route.request().method() === "PATCH"
          ? route.fulfill({ status: 500, body: "{}", contentType: "application/json" })
          : route.fallback(),
      { times: 1 },
    );
    await selectOption(weekStart(page), { label: t("shell.preferences.week.saturday") });
    const errorToast = errors.locator(".toast");
    await expect(errorToast).toBeVisible();
    // Measured once both rest: the new toast rises into place (toast-in moves it by the gap).
    await Promise.all([errorToast, undoToast].map(settled));
    const [error, undo, main] = await Promise.all([
      box(errorToast),
      box(undoToast),
      box(page.locator("main#main")),
    ]);
    expect(Math.round(error.width)).toBe(Math.round(undo.width));
    expect(error.y + error.height).toBeLessThan(undo.y);
    expect(undo.y - (error.y + error.height)).toBeGreaterThanOrEqual(4);
    const middle = main.x + main.width / 2;
    expect(Math.abs(undo.x + undo.width / 2 - middle)).toBeLessThan(12);

    // Away from the pointer, the Undo toast leaves after its time; the error stays.
    await page.mouse.move(1, 1);
    await page.clock.fastForward(UNDO_TOAST_MS + 1_000);
    await expect(undoToast).toHaveCount(0);
    await expect(errorToast).toBeVisible();

    // Escape dismisses the toast that has the focus.
    await errorToast.getByRole("button", { name: t("common.dismiss") }).focus();
    await page.keyboard.press("Escape");
    await expect(errorToast).toHaveCount(0);

    // Undo reverts the change it offers.
    await selectOption(weekStart(page), { label: t("shell.preferences.week.saturday") });
    await status.getByRole("button", { name: t("common.undo") }).click();
    await expect(weekStart(page)).toContainText(t("shell.preferences.week.sunday"));
  } finally {
    await selectOption(weekStart(page), { label: t("shell.preferences.weekStartDefault") });
  }
});
