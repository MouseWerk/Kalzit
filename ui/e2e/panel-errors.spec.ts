import type { Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { pattern, t } from "./support/i18n";
import { expect, signInOwner, test, type World } from "./support/test";

// A dashboard panel whose query fails, as the board draws it (docs/design/blueprint/Panels.dc.html,
// frame 3 and decision 5): a calm warning marker in the header with the details behind it, the
// plain sentence first and the server's own words folded away, the last result kept with the time
// it is from when a refresh fails, and no coloured box filling the panel.

const BROKEN = "Umsatz mit Tippfehler";
const GOOD = "Umsatz Nord";

/** A dashboard with a panel whose SQL has a stray comma, and one that works. */
async function seedDashboard(world: World): Promise<string> {
  const owner = await Api.owner();
  try {
    const panel = (id: string, title: string, sql: string, x: number) => ({
      id,
      type: "timeseries",
      title,
      grid: { x, y: 0, w: 12, h: 8 },
      targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql } }],
    });
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Fehler im Panel"),
      timeRange: { from: "now-30d", to: "now" },
      variables: [],
      panels: [
        panel("p-broken", BROKEN, "SELECT ts AS time,, amount FROM sales", 0),
        panel("p-good", GOOD, SQL.series, 12),
      ],
    });
  } finally {
    await owner.dispose();
  }
}

const markerOf = (page: Page, title: string) =>
  page
    .getByRole("article", { name: title, exact: true })
    .getByRole("button", { name: t("dashboards.panelError.marker", { title }) });

const detailsOf = (page: Page, title: string) =>
  page.getByRole("dialog", { name: new RegExp(t("dashboards.panelError.dialog", { title })) });

test("a failed panel shows a calm marker with details, and Try again runs it again", {
  tag: "@smoke",
}, async ({ page, world }) => {
  const dashboardId = await seedDashboard(world);
  await signInOwner(page, "en");
  await page.goto(`/dashboards/${dashboardId}`);
  const broken = page.getByRole("article", { name: BROKEN, exact: true });

  // The body: the board's failed state, the plain sentence, no parser text and no red box.
  await expect(broken.getByText(t("dashboards.panelError.title"))).toBeVisible();
  await expect(broken.getByText(t("dashboards.panelError.kind.unreadable"))).toBeVisible();
  await expect(broken).not.toContainText("sql parser error");
  await expect(broken.locator(".panel-error")).toHaveCount(0);
  // The working panel next to it stays quiet.
  await expect(markerOf(page, GOOD)).toHaveCount(0);

  // The marker sits in the header, in the state colour only on the sign and the word.
  const marker = markerOf(page, BROKEN);
  await expect(marker).toBeVisible();
  const header = broken.locator(".panel-card__header");
  const [markerBox, headerBox] = [await marker.boundingBox(), await header.boundingBox()];
  expect(markerBox?.y ?? 0).toBeGreaterThanOrEqual(headerBox?.y ?? 0);
  expect((markerBox?.y ?? 0) + (markerBox?.height ?? 0)).toBeLessThanOrEqual(
    (headerBox?.y ?? 0) + (headerBox?.height ?? 0) + 1,
  );
  // Right after the title, as the board draws it, not pushed to the header's far end.
  const titleBox = await broken.locator(".panel-card__title").boundingBox();
  const afterTitle = (markerBox?.x ?? 0) - ((titleBox?.x ?? 0) + (titleBox?.width ?? 0));
  expect(afterTitle).toBeGreaterThanOrEqual(0);
  expect(afterTitle).toBeLessThanOrEqual(16);
  const cardStyle = await broken.evaluate((card) => getComputedStyle(card).borderColor);
  const quiet = await page
    .getByRole("article", { name: GOOD, exact: true })
    .evaluate((card) => getComputedStyle(card).borderColor);
  expect(cardStyle).toBe(quiet);

  // Hovering shows the details; the technical part is folded and holds the server's words.
  await marker.hover();
  const details = detailsOf(page, BROKEN);
  await expect(details).toBeVisible();
  await expect(details.getByText(t("dashboards.panelError.kind.unreadable"))).toBeVisible();
  const technical = details.locator("details");
  await expect(technical.locator("pre")).toBeHidden();
  await details.getByText(t("dashboards.panelError.details")).click();
  await expect(technical.locator("pre")).toContainText("sql parser error");
  await expect(
    details.getByRole("link", { name: t("dashboards.panelError.handbook") }),
  ).toHaveAttribute("href", /\/handbook\/panels#when-a-panel-shows-an-error$/);

  // Try again from the details runs the panel's query again.
  const again = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/panels/p-broken/query"),
  );
  await details.getByRole("button", { name: t("common.retry") }).click();
  await again;
  await expect(details).toHaveCount(0);
  await expect(broken.getByText(t("dashboards.panelError.title"))).toBeVisible();
});

test("a failed refresh keeps the last result and says since when", async ({ page, world }) => {
  const dashboardId = await seedDashboard(world);
  await signInOwner(page, "en");
  await page.goto(`/dashboards/${dashboardId}`);
  const good = page.getByRole("article", { name: GOOD, exact: true });
  await expect(good.locator("canvas").first()).toBeVisible();
  await expect(markerOf(page, GOOD)).toHaveCount(0);

  // The next run of this panel fails at the data source.
  await page.route("**/panels/p-good/query*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        results: {
          A: {
            error: {
              code: "datasource_error",
              reason: "source.connect_refused",
              message: "connection refused",
              params: { address: "127.0.0.1:5432" },
            },
          },
        },
      }),
    }),
  );
  await page.getByRole("button", { name: "Refresh", exact: true }).click();

  const marker = markerOf(page, GOOD);
  await expect(marker).toContainText(/^As of \d{1,2}:\d{2}/);
  // The chart is still there, with no failed state over it.
  await expect(good.locator("canvas").first()).toBeVisible();
  await expect(good.getByText(t("dashboards.panelError.title"))).toHaveCount(0);

  await marker.click();
  const details = detailsOf(page, GOOD);
  await expect(details).toContainText(/The last refresh failed\. The panel shows the result from/);
  await expect(details.getByText(t("dashboards.panelError.kind.unreachable"))).toBeVisible();
  // Escape closes it and leaves the focus on the marker.
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(marker).toBeFocused();
});

test("the details opened by a key take the focus, and Escape gives it back", async ({
  page,
  world,
}) => {
  const dashboardId = await seedDashboard(world);
  await signInOwner(page, "en");
  await page.goto(`/dashboards/${dashboardId}`);
  const broken = page.getByRole("article", { name: BROKEN, exact: true });
  await expect(broken.getByText(t("dashboards.panelError.title"))).toBeVisible();
  const marker = markerOf(page, BROKEN);
  await marker.focus();
  await page.keyboard.press("Enter");
  const details = detailsOf(page, BROKEN);
  await expect(details).toBeVisible();
  // Tab goes through the details: Technical details, then Try again.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(details.getByRole("button", { name: t("common.retry") })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(marker).toBeFocused();
});

test("a viewer without rights on the source sees no source text in the details", async ({
  pageAs,
  world,
}) => {
  const dashboardId = await seedDashboard(world);
  const owner = await Api.owner();
  const viewer = await owner
    .createMember(unique("Vera Viewer"), "viewer")
    .finally(() => owner.dispose());
  const page = await pageAs(viewer.email, viewer.password);
  await page.goto(`/dashboards/${dashboardId}`);
  const broken = page.getByRole("article", { name: BROKEN, exact: true });
  // The server withholds the source's words, its reason included (docs/api/datasources.md, panel
  // query): the viewer gets the code, a neutral message and a request id, so the panel says that
  // the query failed and that a server admin finds the cause with the id, not the parse-error
  // sentence.
  await expect(broken.getByText(t("dashboards.panelError.withheld"))).toBeVisible();
  await expect(broken.getByText(t("dashboards.panelError.kind.unreadable"))).toHaveCount(0);
  await expect(broken.getByText(t("dashboards.panelError.kind.rejected"))).toHaveCount(0);
  await expect(broken).not.toContainText("sql parser error");
  await markerOf(page, BROKEN).click();
  const details = detailsOf(page, BROKEN);
  await expect(details.getByText(t("dashboards.panelError.withheld"))).toBeVisible();
  // The technical details hold only the request id the server admin looks up, without the
  // source's words.
  await details.getByText(t("dashboards.panelError.details"), { exact: true }).click();
  await expect(details.locator("pre")).toContainText(pattern("errors.requestId"));
  await expect(details).not.toContainText("sql parser error");
  await expect(details).not.toContainText("sql.parse_error");
  await expect(details.getByRole("button", { name: t("dashboards.panelError.copy") })).toHaveCount(
    0,
  );
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("the marker and its details fit a 360 px screen", async ({ page, world }) => {
    const dashboardId = await seedDashboard(world);
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`);
    const broken = page.getByRole("article", { name: BROKEN, exact: true });
    await expect(broken.getByText(t("dashboards.panelError.title"))).toBeVisible();
    const marker = markerOf(page, BROKEN);
    await marker.click();
    const details = detailsOf(page, BROKEN);
    await expect(details).toBeVisible();
    const box = await details.boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(360);
    // Nothing on the page scrolls sideways.
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(wide).toBe(false);
  });
});
