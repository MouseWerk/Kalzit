import { Api, regionDashboard, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";

/**
 * The dashboard header and time picker in a real browser: the time shortcuts, the shared cursor
 * across time series panels and the compact header on a phone.
 */

/** The region dashboard with a second time series panel and a shared cursor with tooltip. */
async function sharedDashboard(sourceId: string): Promise<{ id: string; title: string }> {
  const owner = await Api.owner();
  const title = unique("Gemeinsam");
  const model = regionDashboard(title, sourceId) as { panels: Record<string, unknown>[] };
  const first = model.panels[0] as Record<string, unknown>;
  const id = await owner.createDashboard({
    ...model,
    schemaVersion: 2,
    sharedCursor: "tooltip",
    panels: [
      first,
      { ...first, id: "p2", title: "Sales again", grid: { x: 12, y: 0, w: 12, h: 8 } },
    ],
  });
  await owner.dispose();
  return { id, title };
}

test("t and the arrow keys move the range; the shortcuts are listed in the help", async ({
  page,
  world,
}) => {
  await signInOwner(page);
  await page.goto(`/dashboards/${world.dashboardId}`);
  await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
  const range = page.locator(".time-picker__button");
  const before = (await range.textContent()) ?? "";
  await page.keyboard.press("t");
  await page.keyboard.press("ArrowLeft");
  await expect(page).toHaveURL(/from=now-12h&to=now-6h|to=now-6h.*from=now-12h/);
  // The URL changes before the page has drawn the new range; the next shortcut starts from the
  // range on screen, so it waits for that (and for the reload to finish) instead of racing it.
  await expect(range).not.toHaveText(before);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.keyboard.press("t");
  await page.keyboard.press("z");
  await expect(page).toHaveURL(/from=now-15h/);
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: t("shortcuts.title") });
  await expect(help.getByText(t("shortcuts.time.back"))).toBeVisible();
  await expect(help.getByText(t("shortcuts.time.zoomOut"))).toBeVisible();
  // The time range applies here, so it comes first; the focus starts in the search.
  await expect(help.locator(".shortcuts__title").first()).toContainText(t("shortcuts.area.time"));
  await expect(help.getByRole("searchbox", { name: t("shortcuts.search") })).toBeFocused();
  // Only the list scrolls: the head with the search stays in view.
  await help.locator(".shortcuts-help__list").evaluate((list) => list.scrollTo(0, 10_000));
  await expect(help.getByRole("searchbox", { name: t("shortcuts.search") })).toBeInViewport();
  // "?" closes it again from outside the search field.
  await help.getByRole("button", { name: t("shortcuts.close") }).focus();
  await page.keyboard.press("?");
  await expect(help).toHaveCount(0);
});

test("the shared cursor draws the same time in every time series panel within one frame", async ({
  page,
  world,
}) => {
  const { id } = await sharedDashboard(world.sourceId);
  await signInOwner(page);
  await page.goto(`/dashboards/${id}`);
  await expect(page.getByRole("group", { name: "Sales", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Sales again" })).toBeVisible();
  await expect(page.locator(".uplot")).toHaveCount(2);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const drawn = await page.evaluate(async () => {
    const [first, second] = document.querySelectorAll<HTMLElement>(".ts__plot");
    if (first === undefined || second === undefined) {
      return null;
    }
    const box = first.getBoundingClientRect();
    first.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      }),
    );
    // The next frame: both lines must already stand there.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const x = (plot: HTMLElement) =>
      plot.querySelector<HTMLElement>(".ts__cursor-line")?.style.getPropertyValue("--cursor-x") ??
      null;
    return {
      first: x(first),
      second: x(second),
      // Tooltips lie above the page, outside their panels. The second panel's is the one that
      // stands beside that panel's cursor line: inside its plot's box, on both axes.
      tooltip: [...document.querySelectorAll(".ts__tooltip[data-placed]")].filter((tip) => {
        const at = tip.getBoundingClientRect();
        const plot = second.getBoundingClientRect();
        return (
          at.left >= plot.left &&
          at.right <= plot.right &&
          at.top >= plot.top &&
          at.bottom <= plot.bottom
        );
      }).length,
    };
  });
  expect(drawn).not.toBeNull();
  expect(drawn?.second).not.toBeNull();
  // The same time at the same place: both panels are as wide, to a fraction of a pixel.
  expect(Number.parseFloat(drawn?.second ?? "")).toBeCloseTo(
    Number.parseFloat(drawn?.first ?? ""),
    1,
  );
  expect(drawn?.tooltip).toBe(1);
});

// The dashboard has no column of tools beside the panels: every one of its former options is in
// the toolbar, in "View", in "More" or, while editing, behind "Add".
test("1440x900: the former rail's options are reachable from the toolbar, viewing and editing", async ({
  page,
  world,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInOwner(page);
  await page.goto(`/dashboards/${world.dashboardId}`);
  await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Dashboard tools" })).toHaveCount(0);

  const view = page.getByRole("button", { name: t("toolbar.view"), exact: true });
  await view.click();
  const viewMenu = page.getByRole("menu", { name: t("toolbar.view") });
  for (const key of ["toolbar.view.filters", "toolbar.view.annotations"]) {
    await expect(
      viewMenu.getByRole("menuitemcheckbox", { name: t(key), exact: true }),
    ).toHaveAttribute("aria-checked", "true");
  }
  for (const key of [
    "dashboardTools.view.kiosk",
    "dashboardTools.view.tv",
    "toolbar.view.fullscreen",
  ]) {
    await expect(viewMenu.getByRole("menuitem", { name: t(key), exact: true })).toBeVisible();
  }
  // Hiding the filter bar takes the variables out of the toolbar.
  await expect(page.locator(".dash-filters")).toBeVisible();
  await viewMenu.getByRole("menuitemcheckbox", { name: t("toolbar.view.filters") }).click();
  await expect(page.locator(".dash-filters")).toHaveCount(0);

  await page.getByRole("button", { name: t("toolbar.more"), exact: true }).click();
  const more = page.getByRole("menu", { name: t("toolbar.more") });
  for (const key of ["dashboards.settings", "dashboards.versions", "toolbar.info"]) {
    await expect(more.getByRole("menuitem", { name: t(key), exact: true })).toBeVisible();
  }
  await expect(
    more.getByRole("menuitemcheckbox", { name: t("shell.pins.pinHere"), exact: true }),
  ).toBeVisible();
  await more.getByRole("menuitem", { name: t("toolbar.info"), exact: true }).click();
  await expect(page.getByRole("dialog", { name: t("toolbar.info.title") })).toBeVisible();
  await page.keyboard.press("Escape");

  // Share holds copying the link and the export.
  await page.getByRole("button", { name: t("toolbar.shareOptions"), exact: true }).click();
  const share = page.getByRole("menu", { name: t("toolbar.shareOptions") });
  for (const key of ["toolbar.share.copyLink", "dashboardTools.export"]) {
    await expect(share.getByRole("menuitem", { name: t(key), exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");

  // Editing: Add opens its popover under the button; Settings is a button of its own.
  await page.getByRole("button", { name: t("dashboards.edit"), exact: true }).click();
  await expect(
    page.getByRole("button", { name: t("dashboards.settings"), exact: true }),
  ).toBeVisible();
  const add = page.getByRole("button", { name: t("toolbar.add"), exact: true });
  await add.click();
  const popover = page.getByRole("dialog", { name: t("toolbar.add") });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("searchbox", { name: t("toolbar.add.search") })).toBeFocused();
  for (const key of ["toolbar.add.row", "toolbar.add.library", "toolbar.add.variable"]) {
    await expect(popover.getByRole("button", { name: new RegExp(`^${t(key)}`) })).toBeVisible();
  }
  const addBox = await add.boundingBox();
  const popoverBox = await popover.boundingBox();
  expect(popoverBox?.y ?? 0).toBeGreaterThanOrEqual((addBox?.y ?? 0) + (addBox?.height ?? 0));
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(add).toBeFocused();
  // The add button at the canvas' end opens the same popover.
  await page.getByRole("button", { name: t("dashboards.addPanelOrRow"), exact: true }).click();
  await expect(popover).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("the header takes two rows and the overflow menu holds the other actions", async ({
    page,
    world,
  }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${world.dashboardId}`);
    await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
    // Two rows of buttons, never a third; the filters below them are choices, not buttons.
    const rows = await page
      .locator(".dash-toolbar button:not(.dash-filters button)")
      .evaluateAll((buttons) => {
        const tops = buttons.map((b) => b.getBoundingClientRect().top).sort((a, b) => a - b);
        return tops.filter((top, i) => i === 0 || top - (tops[i - 1] ?? top) > 12).length;
      });
    expect(rows).toBeLessThanOrEqual(2);
    await expect(page.getByRole("button", { name: t("dashboards.edit"), exact: true })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: t("toolbar.more"), exact: true }).click();
    const menu = page.getByRole("menu", { name: t("toolbar.more") });
    for (const key of [
      "dashboards.edit",
      "dashboards.versions",
      "dashboardTools.view.tv",
      "toolbar.view.fullscreen",
      "toolbar.info",
    ]) {
      await expect(menu.getByRole("menuitem", { name: t(key), exact: true })).toBeVisible();
    }
    for (const key of ["toolbar.view.filters", "toolbar.view.annotations"]) {
      await expect(menu.getByRole("menuitemcheckbox", { name: t(key), exact: true })).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });
});
