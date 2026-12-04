import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { QueryOutcome } from "../../api/generated/shapes";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { defaultOutcome, PG_ID } from "../datasources/test/fakeDatasources";
import { emptyModel, type PanelModel } from "./model";
import { addDashboard, addFolder } from "./test/fakeDashboards";

/**
 * A dashboard panel's failures as the board draws them (docs/design/blueprint/Panels.dc.html,
 * frame 3 and decision 5): a calm marker in the header with the details behind it, the last
 * result kept on a failed refresh, and no coloured error box in the body.
 */

/** The SQL check's answer for a stray comma (sql.rs, `sql.parse_error`). */
const PARSE_ERROR: QueryOutcome = {
  error: {
    code: "query_rejected",
    reason: "sql.parse_error",
    message:
      "the query could not be checked: sql parser error: Expected: end of statement, found: , at Line: 1, Column: 47",
    params: {
      detail: "sql parser error: Expected: end of statement, found: , at Line: 1, Column: 47",
    },
  },
};

function panel(id: string, title: string, targets: PanelModel["targets"]): PanelModel {
  return {
    id,
    type: "table",
    title,
    grid: { x: 0, y: 0, w: 12, h: 8 },
    targets,
    transformations: [],
    options: {},
    fieldConfig: {},
  };
}

const target = (refId: string, sql: string) => ({
  refId,
  datasourceId: PG_ID,
  query: { sql },
});

function setup(panels: PanelModel[], role: "editor" | "viewer" = "editor") {
  const server = installFakeServer({
    signedIn: true,
    user: { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] },
  });
  addFolder(server.areas.dashboards, "f-ops", "Operations");
  addDashboard(
    server.areas.dashboards,
    "d-main",
    { ...emptyModel("Main"), panels },
    {
      folderId: "f-ops",
    },
  );
  return server;
}

/** Answers every query with `outcome` while `failing` says so, else as the fake source does. */
function failWhile(
  server: ReturnType<typeof setup>,
  failing: () => boolean,
  outcome = PARSE_ERROR,
) {
  const fallback = server.areas.datasources.respond;
  server.areas.datasources.respond = (item, range, variables) =>
    failing() ? outcome : fallback(item, range, variables);
}

describe("panel errors", () => {
  it("shows a failed panel calmly: the plain sentence in the body, the server's words behind the marker", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT id,, name FROM orders")])]);
    failWhile(server, () => true);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    const state = (await within(orders).findByText("The query failed")).closest('[role="status"]');
    expect(state?.textContent).toContain("The query failed");
    expect(state?.textContent).toContain("Kalzit could not read the query.");
    // No red box and no parser text on the panel itself.
    expect(orders.querySelector(".panel-error")).toBeNull();
    expect(orders.textContent).not.toContain("sql parser error");

    await user.click(
      within(orders).getByRole("button", { name: "Problem in “Orders”: show details" }),
    );
    const details = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    expect(within(details).getByText(/^Kalzit could not read the query\./)).toBeTruthy();
    const technical = within(details).getByText("Technical details");
    expect(technical.closest("details")?.textContent).toContain("Column: 47");
    expect(within(details).getByRole("link", { name: "Help in the handbook" })).toHaveProperty(
      "href",
      expect.stringMatching(/\/handbook\/panels#when-a-panel-shows-an-error$/),
    );
    // Escape closes the details and gives the focus back to the marker.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Problem in/ })).toBeNull());
    expect(document.activeElement).toBe(
      within(orders).getByRole("button", { name: "Problem in “Orders”: show details" }),
    );
  });

  it("moves the focus into the details opened by a key, so Tab reaches their actions", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT 1")])]);
    failWhile(server, () => true);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("The query failed");
    const marker = within(orders).getByRole("button", {
      name: "Problem in “Orders”: show details",
    });
    marker.focus();
    await user.keyboard("{Enter}");
    const details = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    await waitFor(() => expect(details.contains(document.activeElement)).toBe(true));
    expect(document.activeElement?.textContent).toContain("The query failed");

    await user.tab();
    expect(document.activeElement?.textContent).toBe("Technical details");
    await user.tab();
    expect(document.activeElement).toBe(within(details).getByRole("button", { name: "Try again" }));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Problem in/ })).toBeNull());
    expect(document.activeElement).toBe(marker);

    // Tab past the last action closes the details and goes back to the marker.
    await user.keyboard("{Enter}");
    const again = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    within(again).getByRole("link", { name: "Help in the handbook" }).focus();
    await user.tab();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Problem in/ })).toBeNull());
    expect(document.activeElement).toBe(marker);
  });

  it("closes the details when the focus leaves the marker for elsewhere", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT 1")])]);
    failWhile(server, () => true);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("The query failed");
    const marker = within(orders).getByRole("button", {
      name: "Problem in “Orders”: show details",
    });
    await user.click(marker);
    await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    marker.focus();
    within(orders).getByRole("button", { name: "Inspect" }).focus();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Problem in/ })).toBeNull());
  });

  it("shows a viewer without rights on the source only the plain sentence and the request id", async () => {
    const server = setup(
      [panel("p1", "Orders", [target("A", "SELECT id,, name FROM orders")])],
      "viewer",
    );
    failWhile(server, () => true, {
      error: { ...PARSE_ERROR.error, requestId: "req-7f3a" },
    } as QueryOutcome);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("The query failed");
    expect(orders.textContent).toContain("Kalzit could not read the query.");
    await user.click(
      within(orders).getByRole("button", { name: "Problem in “Orders”: show details" }),
    );
    const details = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    expect(details.textContent).toContain("Kalzit could not read the query.");
    expect(details.textContent).not.toContain("sql parser error");
    expect(details.textContent).not.toContain("Column: 47");
    expect(details.textContent).not.toContain("sql.parse_error");
    expect(
      within(details).getByText("Technical details").closest("details")?.textContent,
    ).toContain("req-7f3a");
    expect(within(details).queryByRole("button", { name: "Copy details" })).toBeNull();
    expect(within(details).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("runs the queries again from Try again, in the body and in the details", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT 1")])]);
    let failing = true;
    failWhile(server, () => failing);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("The query failed");
    const before = server.areas.dashboards.panelQueries.length;
    await user.click(within(orders).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(server.areas.dashboards.panelQueries.length).toBeGreaterThan(before),
    );
    await waitFor(() =>
      expect(within(orders).getByRole("button", { name: "Try again" })).toHaveProperty(
        "disabled",
        false,
      ),
    );

    await user.click(
      within(orders).getByRole("button", { name: "Problem in “Orders”: show details" }),
    );
    const details = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    failing = false;
    await user.click(within(details).getByRole("button", { name: "Try again" }));
    expect(await within(orders).findByText("Ada")).toBeTruthy();
    expect(within(orders).queryByRole("button", { name: /Problem in/ })).toBeNull();
  });

  it("keeps the last result on a failed refresh and says since when", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT * FROM orders")])]);
    let failing = false;
    failWhile(server, () => failing);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("Ada");

    failing = true;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const marker = await within(orders).findByRole("button", {
      name: "Problem in “Orders”: show details",
    });
    expect(marker.textContent).toMatch(/^As of \d{1,2}:\d{2}( [AP]M)?/);
    // The old answer stays drawn, without the failed state over it.
    expect(within(orders).getByText("Ada")).toBeTruthy();
    expect(within(orders).queryByText("The query failed")).toBeNull();

    await user.click(marker);
    const details = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    expect(details.textContent).toMatch(
      /The last refresh failed\. The panel shows the result from \d{1,2}:\d{2}( [AP]M)?\./,
    );
    expect(details.textContent).toContain("Kalzit could not read the query.");
  });

  it("draws the other query when one of two fails and names the missing one", async () => {
    const server = setup([
      panel("p1", "Orders", [target("A", "SELECT 1"), target("B", "SELECT broken")]),
    ]);
    const fallback = server.areas.datasources.respond;
    server.areas.datasources.respond = (item, range, variables) =>
      item.refId === "B"
        ? {
            error: {
              code: "datasource_error",
              reason: "source.connect_refused",
              message: "refused",
              params: { address: "db:5432" },
            },
          }
        : fallback(item, range, variables);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    expect(await within(orders).findByText("Ada")).toBeTruthy();
    const marker = within(orders).getByRole("button", {
      name: "Problem in “Orders”: show details",
    });
    expect(marker.textContent).toBe("Query B missing");
    expect(within(orders).queryByText("The query failed")).toBeNull();

    await user.click(marker);
    const details = await screen.findByRole("dialog", { name: /Problem in “Orders”/ });
    expect(details.textContent).toContain("1 of 2 queries failed; the panel shows the others.");
    expect(details.textContent).toContain("The data source did not answer.");
    expect(
      within(details).getByText("Technical details").closest("details")?.textContent,
    ).toContain("db:5432");
  });

  it("opens Inspect from the failed state, with the query's own error", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT 1")])]);
    failWhile(server, () => true);
    const { user } = renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("The query failed");
    await user.click(within(orders).getByRole("button", { name: "Inspect" }));
    const inspect = await screen.findByRole("dialog", { name: "Inspect “Orders”" });
    expect(inspect.textContent).toContain("Column: 47");
  });

  it("keeps working panels quiet: no marker without a failure", async () => {
    const server = setup([panel("p1", "Orders", [target("A", "SELECT 1")])]);
    server.areas.datasources.respond = defaultOutcome;
    renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await within(orders).findByText("Ada");
    expect(within(orders).queryByRole("button", { name: /Problem in/ })).toBeNull();
  });
});
