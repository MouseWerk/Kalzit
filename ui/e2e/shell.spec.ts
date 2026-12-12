import type { Page } from "@playwright/test";
import { Api, regionDashboard, unique } from "./support/api";
import { seriousViolations } from "./support/axe";
import { t } from "./support/i18n";
import { findOverflow } from "./support/overflow";
import { expect, signInOwner, test } from "./support/test";

test("Ctrl+B collapses and expands the sidebar, and the choice survives a reload", async ({
  page,
}) => {
  await signInOwner(page);
  const shell = page.locator(".shell");
  const toggle = page.getByRole("button", { name: t("nav.sidebar"), exact: true });
  await expect(shell).toHaveAttribute("data-sidebar", "expanded");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("ControlOrMeta+B");
  await expect(shell).toHaveAttribute("data-sidebar", "collapsed");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // The rail keeps every entry reachable by name.
  await expect(
    page.getByRole("navigation", { name: t("nav.label") }).getByRole("link", {
      name: t("dashboards.nav"),
    }),
  ).toBeVisible();

  await page.reload();
  await expect(shell).toHaveAttribute("data-sidebar", "collapsed");

  await page.keyboard.press("ControlOrMeta+B");
  await expect(shell).toHaveAttribute("data-sidebar", "expanded");
  await toggle.click();
  await expect(shell).toHaveAttribute("data-sidebar", "collapsed");
  await toggle.click();
  await expect(shell).toHaveAttribute("data-sidebar", "expanded");
});

test("/ opens the search, and the workspace card opens the organization menu", async ({ page }) => {
  await signInOwner(page);
  await page.keyboard.press("/");
  const palette = page.getByRole("dialog", { name: t("shell.palette.title") });
  await expect(palette).toBeVisible();
  // Inside the palette's field, "/" is typed like any other letter.
  await page.keyboard.press("/");
  await expect(palette.getByRole("combobox")).toHaveValue("/");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  const card = page.locator("button.org-switcher");
  await card.click();
  const menu = page.getByRole("menu", { name: t("shell.org.menu") });
  // Focus starts on the first entry. A server admin's menu starts with the organizations ("All
  // organizations…", board Access084 frame 6); the organization's own links follow.
  await expect(menu.getByRole("menuitem", { name: t("shell.org.allSearch") })).toBeFocused();
  await expect(menu.getByRole("menuitem", { name: t("shell.org.settings") })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(card).toBeFocused();
});

test("Ctrl+B does nothing while typing in a field", async ({ page }) => {
  await signInOwner(page);
  await page.goto("/dashboards");
  await page.getByRole("searchbox", { name: t("dashboards.search") }).fill("abc");
  await page.keyboard.press("ControlOrMeta+B");
  await expect(page.locator(".shell")).toHaveAttribute("data-sidebar", "expanded");
});

const SECTIONS = [
  ["admin.teams.title", "/admin/org/teams"],
  ["admin.roles.title", "/admin/org/roles"],
  ["admin.audit.title", "/admin/org/audit"],
  ["usage.title", "/admin/server/usage"],
  ["admin.users.title", "/admin/server/users"],
  ["admin.orgs.title", "/admin/server/organizations"],
  ["admin.audit.title", "/admin/server/audit"],
] as const;

test("Verwaltung opens from its one entry in the organization group", async ({ page }) => {
  await signInOwner(page);
  const nav = page.getByRole("navigation", { name: t("nav.label") });
  // Members, settings and the administration are one entry now (board SettingsRedesign2).
  await expect(nav.getByRole("link", { name: t("nav.members"), exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: t("settings.nav"), exact: true })).toHaveCount(0);
  const admin = nav.getByRole("link", { name: t("admin.nav"), exact: true });
  await admin.click();
  // The first visit opens the organization's first section.
  await expect(page).toHaveURL(/\/admin\/org\/members$/);
  await expect(
    page.getByRole("heading", { level: 1, name: t("admin.members.title"), exact: true }),
  ).toBeVisible();
  await expect(admin).toHaveAttribute("aria-current", "page");
});

test("every administration section opens from the section list", { tag: "@smoke" }, async ({
  page,
}) => {
  await signInOwner(page);
  await page.goto("/admin/org/members");
  const list = page.getByRole("navigation", { name: t("settings.frame.adminNav") });
  const levels = list.getByRole("radiogroup", { name: t("settings.frame.level.label") });
  for (const [label, path] of SECTIONS) {
    const level = path.startsWith("/admin/server/") ? "server" : "org";
    const option = levels.getByRole("radio", { name: t(`settings.frame.level.${level}`) });
    if ((await option.getAttribute("aria-checked")) !== "true") {
      await option.click();
    }
    await list.getByRole("link", { name: t(label), exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(list.getByRole("link", { name: t(label), exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
});

/** The element's box, which must be inside the window. */
async function boxInView(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  const view = page.viewportSize();
  expect(box).not.toBeNull();
  expect(view).not.toBeNull();
  if (box === null || view === null) throw new Error("no box");
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  return box;
}

/**
 * Scrolls the page's scroll container (the main area next to the sidebar, the window on a phone)
 * and waits until it got there.
 */
async function scrollPage(page: Page, y: number) {
  // Repeated until it sticks: content still loading may make the page shorter at first.
  await expect
    .poll(() =>
      page.evaluate((top) => {
        const main = document.querySelector<HTMLElement>(".shell__main");
        if (main !== null && getComputedStyle(main).overflowY === "auto") {
          main.scrollTo(0, top);
          return main.scrollTop;
        }
        window.scrollTo(0, top);
        return window.scrollY;
      }, y),
    )
    .toBeGreaterThan(200);
}

for (const viewport of [
  { width: 1440, height: 520 },
  { width: 360, height: 640 },
]) {
  test(`the top bar stays at the top while the page scrolls, ${viewport.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await signInOwner(page);
    await page.goto("/admin/server/appearance");
    await expect(page.locator(".settings-row").first()).toBeVisible();
    await scrollPage(page, 4000);
    const bar = await boxInView(page, ".top-bar");
    expect(bar.y).toBe(0);
  });
}

test("the settings navigation stays in view while the section scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 520 });
  await signInOwner(page);
  await page.goto("/admin/server/appearance");
  await expect(page.getByRole("navigation", { name: t("settings.frame.adminNav") })).toBeVisible();
  await expect(page.locator(".settings-row").first()).toBeVisible();
  await scrollPage(page, 4000);
  const bar = await boxInView(page, ".top-bar");
  const nav = await boxInView(page, ".settings-nav");
  // Right below the bar, filling the height under it.
  expect(nav.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(nav.y).toBeLessThan(bar.y + bar.height + 40);
});

test("a dashboard's toolbar sticks right below the top bar", async ({ page, world, glitches }) => {
  glitches.allow(
    "scroll-jump",
    /shell__main/,
    "the test scrolls the page itself to check the bars",
  );
  const owner = await Api.owner();
  const model = regionDashboard(unique("Lang"), world.sourceId);
  const [first] = model.panels as Record<string, unknown>[];
  model.panels = [0, 1, 2, 3, 4, 5].map((i) => ({
    ...first,
    id: `p${i + 1}`,
    title: `Sales ${i + 1}`,
    grid: { x: 0, y: i * 8, w: 12, h: 8 },
  }));
  const id = await owner.createDashboard(model);
  await owner.dispose();
  await page.setViewportSize({ width: 1440, height: 600 });
  await signInOwner(page);
  await page.goto(`/dashboards/${id}`);
  await expect(page.getByRole("group", { name: "Sales 1" })).toBeVisible();
  await scrollPage(page, 600);
  const bar = await boxInView(page, ".top-bar");
  const toolbar = await boxInView(page, ".dash-toolbar");
  expect(Math.round(toolbar.y)).toBe(Math.round(bar.y + bar.height));
});
test("a pin's menu opens beside it, whole and usable", async ({ page, world }) => {
  const owner = await Api.owner();
  await owner.context.put(`/api/orgs/${owner.orgId}/dashboards/${world.dashboardId}/pin`);
  await owner.dispose();
  await signInOwner(page);
  const more = page.getByRole("button", {
    name: t("shell.pins.actionsNamed", { name: world.dashboardTitle }),
  });
  await more.click();
  const menu = page.getByRole("menu", {
    name: t("shell.pins.actionsNamed", { name: world.dashboardTitle }),
  });
  await expect(menu).toBeVisible();
  const box = await boxInView(page, '[role="menu"]');
  // A real menu, not a sliver: wide enough for its items, and not over the sidebar's buttons.
  expect(box.width).toBeGreaterThan(120);
  const trigger = await more.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual((trigger?.x ?? 0) + (trigger?.width ?? 0));
  await menu.getByRole("menuitem", { name: t("shell.pins.unpin") }).click();
  await expect(menu).toBeHidden();
  await expect(more).toBeHidden();
});

test("signing out from a page that polls sends nothing with the ended session", async ({
  page,
}) => {
  await signInOwner(page);
  // The instances page asks the server again every few seconds.
  await page.goto("/admin/server/instances");
  await expect(page.getByRole("heading", { name: t("admin.instances.title") })).toBeVisible();
  const refused: string[] = [];
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() === 401 && path !== "/api/me") {
      refused.push(`${response.request().method()} ${path}`);
    }
  });
  await page.getByRole("button", { name: t("userMenu.label") }).click();
  await page.getByRole("menuitem", { name: t("userMenu.signOut"), exact: true }).click();
  // The shell changes while the sign-in page loads: nothing of it asks the server again.
  await page.keyboard.press("ControlOrMeta+B");
  await expect(page.getByRole("heading", { name: t("access.login.title") })).toBeVisible();
  // Long enough for a poll or a refetch that was still on its way to arrive.
  await page.waitForTimeout(1000);
  expect(refused).toEqual([]);
});

test("a click into the plugin drop zone draws no focus ring, the keyboard does", async ({
  page,
}) => {
  await signInOwner(page);
  await page.goto("/admin/server/plugins");
  await page.getByRole("button", { name: t("plugins.install.open") }).click();
  const dialog = page.getByRole("dialog", { name: t("plugins.install.title") });
  const drop = dialog.locator(".plugin-drop");
  const input = dialog.getByLabel(t("plugins.install.drop"));
  const outline = () => drop.evaluate((element) => getComputedStyle(element).outlineStyle);
  const chooser = page.waitForEvent("filechooser");
  await drop.click();
  await chooser;
  await expect(input).toBeFocused();
  expect(await outline()).toBe("none");
  // Away and back with the keyboard: now the ring shows.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(input).toBeFocused();
  expect(await outline()).not.toBe("none");
});

test("the appearance preview sits beside the rows by the room of the section, not the window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await signInOwner(page);
  await page.goto("/admin/server/appearance");
  const card = page.locator(".settings-appearance > .card");
  const preview = page.locator(".settings-preview");
  await expect(preview).toBeVisible();
  const shell = page.locator(".shell");
  const beside = async () => {
    const [a, b] = [await card.boundingBox(), await preview.boundingBox()];
    return a !== null && b !== null && b.x >= a.x + a.width;
  };
  const below = async () => {
    const [a, b] = [await card.boundingBox(), await preview.boundingBox()];
    return a !== null && b !== null && b.y >= a.y + a.height;
  };
  // With the rail, a 1200 px window leaves the section room for both side by side.
  await page.keyboard.press("ControlOrMeta+B");
  await expect(shell).toHaveAttribute("data-sidebar", "collapsed");
  await expect.poll(beside).toBe(true);
  // The full sidebar takes that room: the preview goes below the rows, the window unchanged.
  await page.keyboard.press("ControlOrMeta+B");
  await expect(shell).toHaveAttribute("data-sidebar", "expanded");
  await expect.poll(below).toBe(true);
});

test("signing out of a dashboard with unsaved changes asks first", { tag: "@smoke" }, async ({
  page,
  world,
}) => {
  const owner = await Api.owner();
  const id = await owner.createDashboard(regionDashboard(unique("Abmelden"), world.sourceId));
  await owner.dispose();
  await signInOwner(page);
  await page.goto(`/dashboards/${id}`);
  // An unsaved change: a new title, applied in the settings but not saved.
  const title = unique("Ungespeichert");
  await page
    .getByRole("button", { name: t("dashboards.edit") })
    .first()
    .click();
  await page.getByRole("button", { name: t("dashboards.settings"), exact: true }).click();
  await page.getByLabel(t("dashboards.settings.dashboardTitle")).fill(title);
  await page.getByRole("button", { name: t("dashboards.editor.apply") }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const refused: string[] = [];
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() === 401 && path !== "/api/me") {
      refused.push(`${response.request().method()} ${path}`);
    }
  });
  const signOut = async () => {
    await page.getByRole("button", { name: t("userMenu.label") }).click();
    await page.getByRole("menuitem", { name: t("userMenu.signOut"), exact: true }).click();
  };

  // Cancel: still on the dashboard, the change still there, still signed in.
  await signOut();
  const ask = page.getByRole("dialog", { name: t("dashboards.leave.title") });
  await ask.getByRole("button", { name: t("dashboards.dialog.cancel") }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole("button", { name: t("dashboards.save") })).toBeVisible();

  // Leave: signed out, and nothing asked the server with the ended session.
  await signOut();
  await ask.getByRole("button", { name: t("dashboards.leave.confirm") }).click();
  await expect(page.getByRole("heading", { name: t("access.login.title") })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(refused).toEqual([]);
});

test("the start page shows a tested source's stored status with its latency", async ({
  page,
  world,
}) => {
  const owner = await Api.owner();
  const tested = await owner.context.post(
    `/api/orgs/${owner.orgId}/datasources/${world.sourceId}/health`,
    { data: {} },
  );
  expect(tested.ok()).toBe(true);
  await owner.dispose();
  await signInOwner(page);
  await page.goto("/");
  const status = page.getByRole("region", { name: t("shell.start.sources") });
  await expect(
    status
      .getByRole("listitem")
      .filter({ hasText: /\d+ ms · / })
      .first(),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: t("shell.start.hints") })).toBeVisible();
});

test("a reload shows the boot state, then the sidebar without entries popping in or moving", async ({
  page,
}) => {
  await signInOwner(page);
  await page.goto("/data-sources");
  await expect(page.getByRole("navigation", { name: t("nav.label") })).toBeVisible();
  // The navigation's rows (by the page they open, or the heading's text) and their top edges, as
  // they are in the first frame the navigation is drawn in, and later.
  await page.addInitScript(() => {
    const rows = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          ".shell__nav .shell__nav-list > li, .shell__nav .shell__pins > .shell__group-heading",
        ),
      ].map((row) => ({
        id: row.querySelector("a")?.getAttribute("href") ?? row.textContent?.trim() ?? "",
        top: Math.round(row.getBoundingClientRect().top),
      }));
    const at = window as unknown as Record<string, unknown>;
    at.__navRows = rows;
    at.__bootSeen = false;
    const observer = new MutationObserver(() => {
      if (document.getElementById("boot") !== null) at.__bootSeen = true;
      if (document.querySelector(".shell__nav") === null) return;
      observer.disconnect();
      // Before the frame is painted: what the first paint shows.
      requestAnimationFrame(() => {
        at.__firstNav = rows();
      });
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await page.waitForFunction(() => "__firstNav" in window);
  expect(await page.evaluate(() => (window as unknown as { __bootSeen: boolean }).__bootSeen)).toBe(
    true,
  );
  // The boot state is gone once the page is there.
  await expect(page.locator("#boot")).toHaveCount(0);
  // Settled: the rows stayed the same for 1.5 s (live updates keep the network busy, so network
  // idle is no signal), at most 15 s after the first frame.
  const [first, settled] = await page.evaluate(async () => {
    const at = window as unknown as {
      __firstNav: { id: string; top: number }[];
      __navRows: () => { id: string; top: number }[];
    };
    const STEP_MS = 250;
    const STABLE_STEPS = 6;
    let last = JSON.stringify(at.__navRows());
    let stable = 0;
    for (let waited = 0; stable < STABLE_STEPS && waited < 15_000; waited += STEP_MS) {
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      const now = JSON.stringify(at.__navRows());
      stable = now === last ? stable + 1 : 0;
      last = now;
    }
    return [at.__firstNav, at.__navRows()];
  });
  expect(first.length).toBeGreaterThan(3);
  expect(settled.map((row) => row.id)).toEqual(first.map((row) => row.id));
  for (const [index, row] of settled.entries()) {
    expect(Math.abs(row.top - (first[index]?.top ?? Number.NaN)), row.id).toBeLessThanOrEqual(1);
  }
});

/*
 * Narrow screens (board MobileNav): a slim top bar and the whole sidebar as a drawer from the
 * left, a modal dialog with a scrim, focus trap and focus return.
 */
test.describe("the navigation drawer at 360 px", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("the slim bar holds the menu, the title, the search and the account, nothing more", async ({
    page,
  }) => {
    await signInOwner(page);
    await page.goto("/dashboards");
    const bar = page.locator(".top-bar");
    const menu = bar.getByRole("button", { name: t("shell.drawer.open") });
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(bar.getByRole("button", { name: t("userMenu.label") })).toBeVisible();
    await expect(bar.getByRole("button", { name: t("shell.top.searchPlaceholder") })).toBeVisible();
    await expect(bar.getByRole("button", { name: t("shell.top.help") })).toHaveCount(0);
    await expect(bar.getByRole("button", { name: t("shell.top.new") })).toHaveCount(0);
    // The bar is 48 px high, its buttons 44 px tap targets; the navigation is not on the page.
    const box = await bar.boundingBox();
    expect(Math.round(box?.height ?? 0)).toBeLessThanOrEqual(49);
    const target = await menu.boundingBox();
    expect(Math.round(target?.width ?? 0)).toBe(44);
    expect(Math.round(target?.height ?? 0)).toBe(44);
    await expect(page.getByRole("navigation", { name: t("nav.label") })).toBeHidden();
    const overflow = await findOverflow(page);
    expect(overflow.offenders).toEqual([]);
  });

  test("opens as a dialog with the focus on the current page, Tab stays inside", async ({
    page,
  }) => {
    await signInOwner(page);
    await page.goto("/dashboards");
    const menu = page.getByRole("button", { name: t("shell.drawer.open") });
    await menu.click();
    const drawer = page.getByRole("dialog", { name: t("shell.drawer.label") });
    await expect(drawer).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    const nav = drawer.getByRole("navigation", { name: t("nav.label") });
    await expect(nav.getByRole("link", { name: t("dashboards.nav") })).toBeFocused();
    // Width: min(20rem, 100% - 3.5rem), so 304 px of 360; the page behind is inert.
    // Measured once it has slid in.
    await expect.poll(async () => Math.round((await drawer.boundingBox())?.x ?? -1)).toBe(0);
    const box = await drawer.boundingBox();
    expect(Math.round(box?.width ?? 0)).toBe(304);
    await expect(page.locator("main")).toHaveAttribute("inert", "");
    // Tab runs through the drawer and comes back to its start, never into the page.
    const close = drawer.getByRole("button", { name: t("shell.drawer.close") });
    await close.focus();
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(
        () => document.activeElement?.closest('[role="dialog"]') !== null,
      );
      expect(inside).toBe(true);
    }
    await page.keyboard.press("Shift+Tab");
    expect(
      await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null),
    ).toBe(true);
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("Escape, the close button, the scrim and Back close it; focus returns", async ({ page }) => {
    await signInOwner(page);
    await page.goto("/dashboards");
    const menu = page.getByRole("button", { name: t("shell.drawer.open") });
    const drawer = page.getByRole("dialog", { name: t("shell.drawer.label") });

    await menu.click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    await menu.click();
    await drawer.getByRole("button", { name: t("shell.drawer.close") }).click();
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    await menu.click();
    await expect(drawer).toBeVisible();
    // A tap on the dimmed page to the right of the drawer.
    await page.mouse.click(340, 400);
    await expect(drawer).toBeHidden();

    // Back closes the drawer and stays on the page (after a move inside the app, so Back has an
    // entry of the app to go to).
    await menu.click();
    await drawer
      .getByRole("navigation", { name: t("nav.label") })
      .getByRole("link", { name: t("datasources.nav") })
      .click();
    await expect(page).toHaveURL(/\/data-sources$/);
    await menu.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/data-sources$/);
  });

  test("a link closes it and the new page takes the focus; the page does not scroll", async ({
    page,
  }) => {
    await signInOwner(page);
    await page.goto("/dashboards");
    const menu = page.getByRole("button", { name: t("shell.drawer.open") });
    await menu.click();
    const drawer = page.getByRole("dialog", { name: t("shell.drawer.label") });
    await expect(drawer).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe(
      "hidden",
    );
    await drawer
      .getByRole("navigation", { name: t("nav.label") })
      .getByRole("link", {
        name: t("datasources.nav"),
      })
      .click();
    await expect(page).toHaveURL(/\/data-sources/);
    await expect(drawer).toBeHidden();
    await expect(page.locator("main")).not.toHaveAttribute("inert");
    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById("main")?.contains(document.activeElement)),
      )
      .toBe(true);
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).overflowY),
    ).not.toBe("hidden");
  });

  test("the organization menu opens inside the drawer, Escape closes it first", async ({
    page,
  }) => {
    await signInOwner(page);
    await page.goto("/dashboards");
    await page.getByRole("button", { name: t("shell.drawer.open") }).click();
    const drawer = page.getByRole("dialog", { name: t("shell.drawer.label") });
    const card = drawer.locator("button.org-switcher");
    await card.click();
    const orgMenu = page.getByRole("menu", { name: t("shell.org.menu") });
    await expect(orgMenu).toBeVisible();
    // In the drawer's flow, under the card, and inside the drawer's width.
    const menuBox = await orgMenu.boundingBox();
    const cardBox = await card.boundingBox();
    const drawerBox = await drawer.boundingBox();
    expect(menuBox?.y ?? 0).toBeGreaterThanOrEqual((cardBox?.y ?? 0) + (cardBox?.height ?? 0));
    expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(
      (drawerBox?.x ?? 0) + (drawerBox?.width ?? 0) + 1,
    );
    await page.keyboard.press("Escape");
    await expect(orgMenu).toBeHidden();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  });

  test("the account menu has Help and spans the window under the bar", async ({ page }) => {
    await signInOwner(page);
    await page.goto("/dashboards");
    await page.getByRole("button", { name: t("userMenu.label") }).click();
    const menu = page.getByRole("menu", { name: t("userMenu.label") });
    await expect(menu.getByRole("menuitem", { name: t("shell.top.shortcuts") })).toBeVisible();
    const box = await menu.boundingBox();
    expect(Math.round(box?.x ?? 0)).toBe(8);
    expect(Math.round(box?.width ?? 0)).toBe(360 - 16);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  test("with reduced motion the drawer appears without sliding", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInOwner(page);
    await page.goto("/dashboards");
    await page.getByRole("button", { name: t("shell.drawer.open") }).click();
    const drawer = page.getByRole("dialog", { name: t("shell.drawer.label") });
    await expect(drawer).toBeVisible();
    const duration = await drawer.evaluate(
      (element) => getComputedStyle(element).transitionDuration,
    );
    expect(duration.split(",").every((part) => Number.parseFloat(part) === 0)).toBe(true);
  });
});

test("at 1280 px the sidebar stays a column: no drawer, no menu button", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInOwner(page);
  await page.goto("/dashboards");
  await expect(page.getByRole("banner")).toBeVisible();
  await expect(page.getByRole("navigation", { name: t("nav.label") })).toBeVisible();
  await expect(page.getByRole("button", { name: t("shell.drawer.open") })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: t("shell.drawer.label") })).toHaveCount(0);
  await expect(
    page.locator(".top-bar").getByRole("button", { name: t("shell.top.help") }),
  ).toBeVisible();
});
