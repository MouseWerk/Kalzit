import type { Locator, Page } from "@playwright/test";
import { Api, unique } from "./support/api";
import { seriousViolations } from "./support/axe";
import { t } from "./support/i18n";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, signInOwner, test } from "./support/test";
import { panelAction, startEditing } from "./support/ui";

/**
 * Linked panels and node actions (Graph084 board, frames 18 to 21), against the shop graph of
 * e2e/fixtures/graph-shop.cypher in Neo4j: a graph selection filters a table, a table selection
 * highlights nodes, a panel takes part only when switched on, and a node action opens another
 * dashboard with the node's value and the time range. On a desktop and on a phone.
 */

const STEP_MS = 15_000;

const CUSTOMERS = "MATCH (c:Customer) RETURN c";
/** The fixture's 8 orders with the customer who placed each, in order: A-1001 (Ana) first. */
const ORDERS =
  "MATCH (c:Customer)-[:PLACED]->(o:Order) RETURN o.name AS order, c.name AS customer ORDER BY o.name";

const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

const PANELS = {
  customers: "Customers",
  orders: "Orders",
  all: "All orders",
  detail: "Customer detail",
} as const;

function dashboards(datasourceId: string, detailId: string) {
  const panel = (
    id: string,
    type: string,
    title: string,
    y: number,
    cypher: string,
    more: Record<string, unknown> = {},
  ) => ({
    id,
    type,
    title,
    grid: { x: 0, y, w: 24, h: 8 },
    targets: [{ refId: "A", datasourceId, query: { cypher } }],
    options: {},
    ...more,
  });
  return {
    schemaVersion: 2,
    title: unique("Linked shop"),
    timeRange: { from: "now-24h", to: "now" },
    panels: [
      panel("customers", "network", PANELS.customers, 0, CUSTOMERS, {
        options: {
          actions: [
            {
              title: "Orders of the customer",
              label: "Customer",
              target: "dashboard",
              dashboardId: detailId,
              params: [{ name: "customer", from: "property", property: "name" }],
              keepTime: true,
              newTab: false,
              public: false,
            },
          ],
        },
        interplay: {
          give: true,
          take: true,
          keys: [{ label: "Customer", property: "name", key: "customer" }],
        },
      }),
      // The field `customer` carries the key of the same name.
      panel("orders", "table", PANELS.orders, 8, ORDERS, {
        interplay: { give: true, take: true },
      }),
      // Takes no part until switched on.
      panel("all", "table", PANELS.all, 16, ORDERS),
    ],
  };
}

function detailDashboard() {
  return {
    schemaVersion: 2,
    title: unique("Customer detail"),
    timeRange: { from: "now-6h", to: "now" },
    variables: [{ name: "customer", label: "Customer", type: "textbox", current: { value: "" } }],
    panels: [
      {
        id: "note",
        type: "text",
        title: PANELS.detail,
        grid: { x: 0, y: 0, w: 24, h: 4 },
        targets: [],
        options: { content: "Orders of $customer" },
      },
    ],
  };
}

const card = (page: Page, title: string) => page.getByRole("article", { name: title, exact: true });

const nodes = (count: number) => t(`graph.count.node.${count === 1 ? "one" : "other"}`, { count });
const edges = (count: number) => t(`graph.count.edge.${count === 1 ? "one" : "other"}`, { count });

/** The dashboard's chip: where the shared selection comes from and how much it holds. */
function chip(page: Page, title: string, what: string): Locator {
  return page.getByText(t("panels.interplay.chip", { title, what }), { exact: true });
}

/** The line above a table that the selection filters. */
function filtered(scope: Locator, shown: number, total: number, title: string): Locator {
  return scope.getByText(t("panels.interplay.rows", { shown, total, title }), { exact: true });
}

/** Shows a graph panel's tables (where it draws) and returns the node table. */
async function nodeTable(scope: Locator, title: string): Promise<Locator> {
  const drawing = scope.getByRole("application", { name: title, exact: true });
  const noWebgl = scope.getByText(t("graph.notice.noWebgl"), { exact: true });
  await expect(drawing.or(noWebgl)).toBeVisible({ timeout: STEP_MS });
  if (await drawing.isVisible()) {
    await scope
      .getByRole("group", { name: t("graph.view.label"), exact: true })
      .getByRole("button", { name: t("graph.view.table"), exact: true })
      .click({ timeout: STEP_MS });
  }
  const table = scope.getByRole("table", {
    name: t("graph.table.nodes", { title, count: 5 }),
    exact: true,
  });
  await expect(table).toBeVisible({ timeout: STEP_MS });
  return table;
}

/** Data rows of a table panel (the header row left out). */
function dataRows(scope: Locator): Locator {
  return scope.locator("tbody tr.vt__row");
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 1600 },
  { name: "phone", width: 360, height: 1800 },
]) {
  test.describe(`linked panels and node actions (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    let sourceId = "";
    let detailId = "";
    let dashboardId = "";

    test.beforeAll(async () => {
      const address = serviceAddress("KALZIT_E2E_NEO4J");
      const owner = await Api.owner();
      try {
        sourceId = await owner.createSource(
          unique("Shop graph for linked panels"),
          "neo4j",
          { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
          { password: GRAPH_FIXTURE.neo4jPassword },
        );
        detailId = await owner.createDashboard(detailDashboard());
      } finally {
        await owner.dispose();
      }
    });

    // A dashboard per test: the viewer's graph selection is kept on the server per panel, so a
    // selection one test leaves behind must not be where the next one starts.
    test.beforeEach(async () => {
      const owner = await Api.owner();
      try {
        dashboardId = await owner.createDashboard(dashboards(sourceId, detailId));
      } finally {
        await owner.dispose();
      }
    });

    test("a selection in the graph filters the table; the chip clears it", async ({ page }) => {
      await signInOwner(page);
      await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
      const orders = card(page, PANELS.orders);
      const all = card(page, PANELS.all);
      await expect(dataRows(orders)).toHaveCount(8, { timeout: STEP_MS });

      await test.step("selecting Clara keeps her two orders", async () => {
        const graph = await nodeTable(card(page, PANELS.customers), PANELS.customers);
        await graph.getByRole("button", { name: "Clara", exact: true }).click();
        await expect(chip(page, PANELS.customers, nodes(1))).toBeVisible({ timeout: STEP_MS });
        await expect(filtered(orders, 2, 8, PANELS.customers)).toBeVisible();
        await expect(dataRows(orders)).toHaveCount(2);
        await expect(orders.getByText("A-1005", { exact: true })).toBeVisible();
        await expect(orders.getByText("A-1006", { exact: true })).toBeVisible();
        // A panel that takes no part stays as it is.
        await expect(dataRows(all)).toHaveCount(8);
      });

      await test.step("no serious accessibility violations with a selection", async () => {
        expect(await seriousViolations(page)).toEqual([]);
      });

      await test.step("the chip's cross clears the selection everywhere", async () => {
        await page
          .getByRole("button", {
            name: t("panels.interplay.clearFrom", { title: PANELS.customers }),
            exact: true,
          })
          .click();
        await expect(chip(page, PANELS.customers, nodes(1))).toHaveCount(0);
        await expect(dataRows(orders)).toHaveCount(8);
        await expect(
          card(page, PANELS.customers).getByText(t("graph.summary.selection", { name: "Clara" })),
        ).toHaveCount(0);
      });
    });

    test("rows chosen in the table highlight nodes; Escape clears them", async ({ page }) => {
      await signInOwner(page);
      await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
      const orders = card(page, PANELS.orders);
      const customers = card(page, PANELS.customers);
      await nodeTable(customers, PANELS.customers);
      await expect(dataRows(orders)).toHaveCount(8, { timeout: STEP_MS });

      await test.step("two orders of Ben and one of Ana mark two customers", async () => {
        // A-1003 and A-1004 are Ben's, A-1001 Ana's: check boxes, as with the keyboard.
        for (const row of [3, 4, 1]) {
          await orders
            .getByRole("checkbox", { name: t("panels.interplay.chooseRow", { row }), exact: true })
            .check();
        }
        await expect(
          chip(page, PANELS.orders, t("panels.interplay.what.rows.other", { count: 3 })),
        ).toBeVisible({ timeout: STEP_MS });
        // The visible line; a live region says the same to screen readers.
        await expect(customers.locator(".graph__marked")).toContainText(
          t("graphCanvas.interplay.marked", {
            nodes: nodes(2),
            edges: edges(0),
            title: PANELS.orders,
          }),
        );
        // The table that gave the selection is not filtered by it.
        await expect(dataRows(orders)).toHaveCount(8);
      });

      await test.step("Select highlighted makes them the graph's own selection", async () => {
        await customers
          .getByRole("button", { name: t("graphCanvas.interplay.selectMarked"), exact: true })
          .click();
        // The graph now gives its selection: the table follows it.
        await expect(chip(page, PANELS.customers, nodes(2))).toBeVisible({ timeout: STEP_MS });
        await expect(filtered(orders, 4, 8, PANELS.customers)).toBeVisible();
      });

      await test.step("Escape clears the selection", async () => {
        // The button that took the highlight is gone with it; Escape reaches the dashboard.
        await page.keyboard.press("Escape");
        await expect(chip(page, PANELS.customers, nodes(2))).toHaveCount(0, { timeout: STEP_MS });
        await expect(dataRows(orders)).toHaveCount(8);
      });
    });

    test("a node action opens a dashboard with the node's value and the time range", async ({
      page,
    }) => {
      await signInOwner(page);
      await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
      const customers = card(page, PANELS.customers);
      const graph = await nodeTable(customers, PANELS.customers);
      await graph.getByRole("button", { name: "Ben", exact: true }).click();
      const actions = customers.getByRole("list", {
        name: t("graphCanvas.actions.of", { name: "Ben" }),
        exact: true,
      });
      const open = actions.getByRole("link", { name: "Orders of the customer", exact: true });
      await expect(open).toHaveAttribute(
        "href",
        `/dashboards/${detailId}?var-customer=Ben&from=now-24h&to=now`,
      );
      await open.click();
      await expect(page).toHaveURL(new RegExp(`/dashboards/${detailId}`), { timeout: STEP_MS });
      await expect(card(page, PANELS.detail)).toContainText("Orders of Ben", { timeout: STEP_MS });
    });
  });
}

test.describe("switching a panel's part on in the panel editor", () => {
  test.use({ viewport: { width: 1280, height: 1600 } });

  let dashboardId = "";

  test.beforeAll(async () => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    const owner = await Api.owner();
    try {
      const sourceId = await owner.createSource(
        unique("Shop graph for the interplay switch"),
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
      dashboardId = await owner.createDashboard(dashboards(sourceId, "none"));
    } finally {
      await owner.dispose();
    }
  });

  test("Take selection switched on makes the table follow the graph", async ({ page }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    await startEditing(page);
    await panelAction(page, PANELS.all, "dashboards.panel.editNamed");

    await test.step("the group shows both switches off and lists the dashboard's key", async () => {
      await page
        .getByRole("button", { name: t("panels.interplay.editor.title"), exact: true })
        .click();
      const take = page.getByRole("switch", {
        name: t("interplay.editor.take"),
        exact: true,
      });
      await expect(take).not.toBeChecked();
      await expect(
        page.getByRole("switch", { name: t("interplay.editor.give"), exact: true }),
      ).not.toBeChecked();
      await take.check();
      const status = page.getByRole("list", {
        name: t("interplay.editor.status"),
        exact: true,
      });
      await expect(status).toContainText(t("interplay.editor.keyFrom", { field: "customer" }), {
        timeout: STEP_MS,
      });
      await page.getByRole("button", { name: t("dashboards.editor.apply"), exact: true }).click();
    });

    await test.step("a selection in the graph now filters it", async () => {
      const graph = await nodeTable(card(page, PANELS.customers), PANELS.customers);
      await graph.getByRole("button", { name: "Emma", exact: true }).click();
      const all = card(page, PANELS.all);
      await expect(filtered(all, 1, 8, PANELS.customers)).toBeVisible({ timeout: STEP_MS });
      await expect(dataRows(all)).toHaveCount(1);
    });
  });
});
