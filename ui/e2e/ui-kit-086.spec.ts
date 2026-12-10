import { checkoutTrace, searchFrame, TRACE_ID } from "../src/panels/trace/test/fixture";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";

/**
 * Kit pieces of the 0.8.6 UI pass (docs/quality/ui/ui-pass-086.md, batch K) on a phone, where
 * they used to fail: a row menu low in the window (UIP-3) and a tab row longer than the window
 * (UIP-38).
 */
test.describe("kit pieces on a phone", () => {
  test.use({ viewport: { width: 360, height: 900 }, locale: "de-DE" });

  test("a row menu low in the window opens whole, a gutter from the edges", async ({
    page,
    world,
  }) => {
    await signInOwner(page, "de");
    await page.goto("/data-sources");
    const button = page.getByRole("button", {
      name: t("datasources.menu.label", { name: world.sourceName }, "de"),
    });
    // The row's "..." about 60 px above the window's lower edge, as in the finding.
    await button.scrollIntoViewIfNeeded();
    await button.evaluate((element) => element.scrollIntoView({ block: "end" }));
    await page.mouse.move(180, 450);
    await page.mouse.wheel(0, 60);
    await button.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const items = menu.getByRole("menuitem");
    expect(await items.count()).toBeGreaterThanOrEqual(5);
    const box = await menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        scrolls: element.scrollHeight > element.clientHeight + 1,
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      };
    });
    // Every item shows without scrolling inside the menu, and the menu keeps 16 px to the edges.
    expect(box.scrolls).toBe(false);
    expect(box.left).toBeGreaterThanOrEqual(16);
    expect(box.top).toBeGreaterThanOrEqual(16);
    expect(box.right).toBeLessThanOrEqual(box.width - 16);
    expect(box.bottom).toBeLessThanOrEqual(box.height - 16);
    for (const item of await items.all()) {
      await expect(item).toBeInViewport({ ratio: 1 });
    }
    // It does not cover its own button.
    const trigger = await button.boundingBox();
    expect(trigger).not.toBeNull();
    if (trigger !== null) {
      const overlaps = box.top < trigger.y + trigger.height && box.bottom > trigger.y;
      expect(overlaps).toBe(false);
    }
  });

  test("a tab row longer than the window scrolls sideways in one line", async ({ page }) => {
    await signInOwner(page, "de");
    const me = (await (await page.request.get("/api/me")).json()) as { orgs: { id: string }[] };
    const orgId = me.orgs[0]?.id ?? "";
    await page.goto(`/admin/server/organizations/${orgId}?tab=audit`);
    const list = page.getByRole("tablist", { name: t("admin.orgPage.tabs", {}, "de") });
    const tabs = list.getByRole("tab");
    await expect(tabs.first()).toBeVisible();
    const rows = await tabs.evaluateAll((all) =>
      all.map((tab) => Math.round(tab.getBoundingClientRect().top)),
    );
    // One line, not two.
    expect(new Set(rows).size).toBe(1);
    const row = await list.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
      windowWidth: document.documentElement.clientWidth,
    }));
    // The row scrolls in itself; the page does not get wider.
    expect(row.scrollWidth).toBeGreaterThan(row.clientWidth);
    expect(row.pageWidth).toBeLessThanOrEqual(row.windowWidth);
    // The chosen tab, the last one, is scrolled into the row's view.
    const chosen = list.getByRole("tab", { selected: true });
    await expect(chosen).toHaveText(t("admin.orgPage.tab.audit", {}, "de"));
    await expect(chosen).toBeInViewport({ ratio: 1 });
    // The arrow keys reach the first tab, which then shows whole.
    await chosen.focus();
    await page.keyboard.press("Home");
    const first = list.getByRole("tab", { selected: true });
    await expect(first).toHaveText(t("admin.orgPage.tab.overview", {}, "de"));
    await expect(first).toBeInViewport({ ratio: 1 });
  });

  test("tabs in a short column keep their height and stay clickable (span detail)", async ({
    page,
  }) => {
    const owner = await Api.owner();
    const sourceId = await owner.createSource(unique("Tempo"), "tempo", {
      url: "http://127.0.0.1:3200",
    });
    await owner.dispose();
    // The source's answers, as in traces-settings-apps.spec.ts: a search, then the trace.
    await page.route(/\/api\/orgs\/[^/]+\/query$/, async (route) => {
      const body = route.request().postDataJSON() as {
        queries: { refId: string; datasourceId: string; query: Record<string, unknown> }[];
      };
      const item = body.queries[0];
      if (item === undefined || item.datasourceId !== sourceId) {
        return route.continue();
      }
      const result =
        typeof item.query.traceId === "string"
          ? { shape: "trace", trace: checkoutTrace() }
          : { shape: "frame", frame: searchFrame() };
      return route.fulfill({ json: { results: { [item.refId]: { result } } } });
    });
    // No Tempo stands behind the source: its tags for the search fields come from here too, or
    // the server's 502 for the unreachable address shows in the console (at once on Linux, where
    // a closed port refuses at once; on Windows only after the test, when loopback refuses late).
    await page.route(new RegExp(`/api/orgs/[^/]+/datasources/${sourceId}/schema$`), (route) =>
      route.fulfill({
        json: {
          kind: "labels",
          labels: ["resource.service.name", "name"],
          values: { "resource.service.name": ["frontend", "checkout"], name: ["GET /checkout"] },
        },
      }),
    );
    await signInOwner(page, "de");
    await page.goto(`/explore?source=${sourceId}`);
    await page
      .getByRole("combobox", { name: t("traces.query.service", {}, "de") })
      .fill("frontend");
    await page.getByRole("button", { name: t("explore.run", {}, "de") }).click();
    const list = page.getByRole("table", { name: t("explore.result", {}, "de") });
    await list
      .getByRole("button", { name: t("traces.open", { id: TRACE_ID.slice(0, 8) }, "de") })
      .click();
    const grid = page.getByRole("treegrid", { name: t("explore.result", {}, "de") });
    await grid.locator('[data-span="00f067aa0ba902b7"]').click();
    const detail = page.getByRole("complementary", { name: t("traces.span", {}, "de") });
    await expect(detail.getByText("upstream timeout after 3 retries")).toBeVisible();
    const tabs = detail.getByRole("tablist", { name: t("traces.span", {}, "de") });
    // The row is as tall as its tabs: the column around it does not squeeze it.
    const heights = await tabs.evaluate((row) => ({
      row: row.getBoundingClientRect().height,
      tab: Math.max(...[...row.children].map((tab) => tab.getBoundingClientRect().height)),
    }));
    expect(heights.row).toBeGreaterThanOrEqual(heights.tab);
    await detail.getByRole("tab", { name: new RegExp(t("traces.tab.events", {}, "de")) }).click();
    await expect(detail.getByText("connect timeout")).toBeVisible();
  });
});
