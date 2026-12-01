import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { pickOption } from "../../test/select";
import { emptyModel, type PanelModel } from "../dashboards/model";
import { addDashboard, addFolder, latest } from "../dashboards/test/fakeDashboards";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { encodeShare } from "../explore/share";
import { ANALYSES_KEY } from "./api";
import { addAnalysis, newestOf, saveElsewhere } from "./test/fakeAnalyses";

function asRole(role: string) {
  return { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] };
}

function setup(role = "editor") {
  return installFakeServer({ signedIn: true, user: asRole(role) });
}

async function runSql(user: ReturnType<typeof renderApp>["user"], sql: string) {
  const editor = await screen.findByRole("textbox", { name: "Query" });
  fireEvent.change(editor, { target: { value: sql } });
  await user.click(screen.getByRole("button", { name: "Run query" }));
}

describe("saving in Explore", () => {
  it("saves a new query with name, location and description, following the range by default", async () => {
    const server = setup();
    const { user, location } = renderApp("/explore");
    expect(await screen.findByText("Untitled query")).toBeTruthy();
    await runSql(user, "SELECT * FROM customers");
    expect(await screen.findByText("Grace")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "Save analysis" });
    // What is saved, and the range is not kept unless asked for.
    expect(within(dialog).getByText("Sales DB")).toBeTruthy();
    expect(within(dialog).getByText("1 query")).toBeTruthy();
    const keep = within(dialog).getByRole("checkbox", { name: /Keep the time range/ });
    expect((keep as HTMLInputElement).checked).toBe(false);
    const place = within(dialog).getByRole("combobox", { name: "Location" });
    expect((place as HTMLSelectElement).value).toBe("");
    expect(
      within(dialog).getByText(/Visible to everyone in the organization who may read analyses/),
    ).toBeTruthy();
    // A name is required.
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Give the analysis a name.")).toBeTruthy();
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Customers");
    await user.type(
      within(dialog).getByRole("textbox", { name: /Description/ }),
      "Everyone who bought",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(server.areas.analyses.saves).toHaveLength(1));
    const model = server.areas.analyses.saves[0]?.body.model as Record<string, unknown>;
    expect(model).toMatchObject({
      schemaVersion: 1,
      title: "Customers",
      description: "Everyone who bought",
      timeRange: null,
      targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM customers" } }],
      visualization: { type: "table" },
    });
    // Saved: its name in the head, the address names it, and a toast leads to the list.
    expect(await screen.findByRole("heading", { name: "Customers" })).toBeTruthy();
    const id = server.areas.analyses.analyses[0]?.id;
    await waitFor(() => expect(location().search).toEqual({ analysis: id }));
    expect(screen.getByText("Saved in Organization (top level)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show in the list" })).toBeTruthy();
    expect(screen.queryByText("Changed")).toBeNull();

    // A change shows "Changed"; Ctrl+S saves it over the stored version.
    fireEvent.change(screen.getByRole("textbox", { name: "Query" }), {
      target: { value: "SELECT name FROM customers" },
    });
    expect(await screen.findByText("Changed")).toBeTruthy();
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(server.areas.analyses.saves).toHaveLength(2));
    expect(server.areas.analyses.saves[1]?.body.version).toBe(1);
    await waitFor(() => expect(screen.queryByText("Changed")).toBeNull());
  });

  it("offers save as, rename, move, versions and discard once saved", async () => {
    const server = setup();
    const stored = addAnalysis(server.areas.analyses, {
      title: "Orders by day",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
    });
    const { user } = renderApp(`/explore?analysis=${stored.id}`);
    expect(await screen.findByRole("heading", { name: "Orders by day" })).toBeTruthy();
    // Opening runs it.
    expect(await screen.findByText("Grace")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "More save options" }));
    const menu = screen.getByRole("menu", { name: "More save options" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.querySelector(".toolbar-menu__label")?.textContent),
    ).toEqual([
      "Save",
      "Save as…",
      "Rename and describe",
      "Move…",
      "Versions and history",
      "Discard changes",
    ]);
    // Nothing changed yet, so nothing to discard.
    expect(
      within(menu)
        .getByRole("menuitem", { name: /Discard changes/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.click(within(menu).getByRole("menuitem", { name: /Rename and describe/ }));
    const rename = await screen.findByRole("dialog", { name: "Rename and describe" });
    expect(within(rename).queryByRole("combobox", { name: "Location" })).toBeNull();
    const name = within(rename).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Orders per day");
    await user.click(within(rename).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(newestOf(stored).model.title).toBe("Orders per day"));
    expect(await screen.findByRole("heading", { name: "Orders per day" })).toBeTruthy();
  });
});

describe("a share link over an open analysis", () => {
  it("detaches the analysis, so saving makes a new one instead of overwriting it", async () => {
    const server = setup();
    const stored = addAnalysis(server.areas.analyses, {
      title: "Orders by day",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
    });
    const { app, user } = renderApp(`/explore?analysis=${stored.id}`);
    expect(await screen.findByRole("heading", { name: "Orders by day" })).toBeTruthy();
    expect(await screen.findByText("Grace")).toBeTruthy();
    const share = encodeShare({
      orgId: "o1",
      datasourceId: PG_ID,
      query: { sql: "SELECT 2" },
      range: { from: "now-1h", to: "now" },
      steps: [],
    });
    await act(() => app.router.navigate({ to: "/explore", search: { share } }));
    expect(await screen.findByText("Query from a link. Check it before you run it.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Orders by day" })).toBeNull();
    expect(screen.getByText("Untitled query")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("dialog", { name: "Save analysis" })).toBeTruthy();
    expect(server.areas.analyses.saves).toHaveLength(0);
  });
});

describe("the conflict on save", () => {
  async function openSaved() {
    const server = setup();
    const stored = addAnalysis(server.areas.analyses, {
      title: "Orders by day",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
    });
    const view = renderApp(`/explore?analysis=${stored.id}`);
    expect(await screen.findByRole("heading", { name: "Orders by day" })).toBeTruthy();
    fireEvent.change(await screen.findByRole("textbox", { name: "Query" }), {
      target: { value: "SELECT name FROM customers" },
    });
    expect(await screen.findByText("Changed")).toBeTruthy();
    saveElsewhere(stored, (model) => ({ ...model, visualization: { type: "barchart" } }));
    return { server, stored, ...view };
  }

  it("names the newer version at once, before anything is saved", async () => {
    const { app } = await openSaved();
    await act(() => app.queryClient.invalidateQueries({ queryKey: [ANALYSES_KEY] }));
    const notice = await screen.findByText("Grace Hopper saved a newer version");
    expect(notice.closest("[role=status]")?.textContent).toMatch(
      /You are working on version 1, the current one is version 2/,
    );
    expect(screen.getByRole("button", { name: "View differences" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load the new version" })).toBeTruthy();
  });

  it("asks before overwriting and keeps the other version in the history", async () => {
    const { server, stored, user } = await openSaved();
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "A newer version exists" });
    expect(within(dialog).getByText(/Grace Hopper saved “Orders by day”/)).toBeTruthy();
    // Both sides' changes against version 1.
    expect(within(dialog).getByText("Query A changed")).toBeTruthy();
    expect(within(dialog).getByText(/^Visualization: .* instead of Table$/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Load version 2" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Save as a copy…" })).toBeTruthy();
    expect(
      within(dialog).getByText(/Version 2 stays in the history and can be restored/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Overwrite anyway" }));
    await waitFor(() => expect(stored.versions).toHaveLength(3));
    expect(server.areas.analyses.saves.at(-1)?.body.version).toBe(2);
    expect(screen.queryByRole("dialog", { name: "A newer version exists" })).toBeNull();
  });

  it("saves a copy instead", async () => {
    const { server, user } = await openSaved();
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "A newer version exists" });
    await user.click(within(dialog).getByRole("button", { name: "Save as a copy…" }));
    const saveAs = await screen.findByRole("dialog", { name: "Save as" });
    expect(within(saveAs).getByRole("textbox", { name: "Name" })).toHaveProperty(
      "value",
      "Orders by day (copy)",
    );
    await user.click(within(saveAs).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.analyses.analyses).toHaveLength(2));
    expect(await screen.findByRole("heading", { name: "Orders by day (copy)" })).toBeTruthy();
  });
});

describe("the list of saved analyses", () => {
  it("lists analyses with their source and opens them read-only without the query right", async () => {
    const server = setup();
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT 1" },
    });
    const locked = addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: { sql: "SELECT 2" },
    });
    server.areas.analyses.noQuery.add(locked.id);
    server.areas.analyses.uses[locked.id] = [{ id: "d1", title: "Board one", deletedAt: null }];
    renderApp("/explore/saved");
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    const open = within(table).getByRole("link", { name: "Open Customers in Explore" });
    expect(open.getAttribute("href")).toMatch(/\/explore\?analysis=/);
    // Without the query right: no lock, the analysis opens to view and run.
    const view = within(table).getByRole("link", { name: "Open Payments" });
    expect(view.getAttribute("href")).toBe(`/explore/saved/${locked.id}`);
    expect(view.title).toMatch(/You cannot change it, because you may not query “Sales DB”/);
    expect(within(table).getByRole("link", { name: "Payments" }).getAttribute("href")).toBe(
      `/explore/saved/${locked.id}`,
    );
    expect(within(table).getByText("no query access for you")).toBeTruthy();
    expect(within(table).getByRole("button", { name: "1 dashboard" })).toBeTruthy();
    expect(screen.getByText("2 analyses in All analyses")).toBeTruthy();
  });

  it("reads on past a page with nothing in it but a cursor, instead of saying it is empty", async () => {
    const server = setup();
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT 1" },
    });
    server.areas.analyses.emptyFirstPage = true;
    renderApp("/explore/saved");
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("link", { name: "Customers" })).toBeTruthy();
  });

  it("writes the search into the address after a pause in typing", async () => {
    const server = setup();
    addAnalysis(server.areas.analyses, { title: "Customers", datasourceId: PG_ID, query: {} });
    const { user, location } = renderApp("/explore/saved/");
    await screen.findByRole("table");
    await user.type(screen.getByRole("searchbox", { name: "Search analyses" }), "Cust");
    await waitFor(() => expect(location().search).toEqual({ q: "Cust" }));
    expect(location().pathname).toBe("/explore/saved");
  });

  it("stays on an analysis opened before the search's pause ended", async () => {
    const server = setup();
    const payments = addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: {},
    });
    server.areas.analyses.noQuery.add(payments.id);
    const { user, location } = renderApp("/explore/saved");
    const table = await screen.findByRole("table");
    await user.type(screen.getByRole("searchbox", { name: "Search analyses" }), "Pay");
    await user.click(within(table).getByRole("link", { name: "Open Payments" }));
    // Longer than the pause (250 ms): a search that still landed would take us back.
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(location().pathname).toBe(`/explore/saved/${payments.id}`);
  });

  it("names who created and saved each analysis, as the server answers", async () => {
    const server = setup();
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT 1" },
      createdBy: "u7",
      createdByName: "Grace Hopper",
    });
    addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: { sql: "SELECT 2" },
      createdBy: "u8",
      createdByName: null,
    });
    renderApp("/explore/saved");
    const table = await screen.findByRole("table");
    const row = (title: string) =>
      within(table)
        .getAllByRole("row")
        .find((r) => within(r).queryByRole("link", { name: title }) !== null);
    const customers = row("Customers");
    const payments = row("Payments");
    if (customers === undefined || payments === undefined) throw new Error("rows missing");
    expect(within(customers).getByText("Grace Hopper")).toBeTruthy();
    // A removed account keeps its place in the list without a name.
    expect(within(payments).getByText("Unknown")).toBeTruthy();
  });

  it("shows an empty location with a way to Explore", async () => {
    setup();
    renderApp("/explore/saved");
    expect(
      await screen.findByRole("heading", { name: "No analyses in All analyses yet" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Explore" })).toBeTruthy();
  });

  it("says when a search found nothing and resets it", async () => {
    const server = setup();
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT 1" },
    });
    const { user } = renderApp("/explore/saved?q=lagerbestand");
    expect(
      await screen.findByRole("heading", { name: "Nothing found for “lagerbestand”" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(await screen.findByRole("link", { name: "Customers" })).toBeTruthy();
  });

  it("moves an analysis to the trash from its menu, and refuses while dashboards link it", async () => {
    const server = setup();
    const free = addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT 1" },
    });
    const linked = addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: { sql: "SELECT 2" },
    });
    server.areas.analyses.uses[linked.id] = [{ id: "d1", title: "Board one", deletedAt: null }];
    const { user } = renderApp("/explore/saved");
    await user.click(await screen.findByRole("button", { name: "Actions for Payments" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to trash" }));
    const refused = await screen.findByRole("dialog", { name: "Move to the trash?" });
    expect(within(refused).getByText(/stays while dashboards show it/)).toBeTruthy();
    expect(await within(refused).findByRole("link", { name: "Board one" })).toBeTruthy();
    // The dialog's own close button and the one at its foot: either closes it.
    const close = within(refused).getAllByRole("button", { name: "Close" }).at(-1);
    if (close !== undefined) {
      await user.click(close);
    }

    await user.click(screen.getByRole("button", { name: "Actions for Customers" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to trash" }));
    const confirm = await screen.findByRole("dialog", { name: "Move to the trash?" });
    await user.click(within(confirm).getByRole("button", { name: "Move to trash" }));
    await waitFor(() => expect(free.deletedAt).not.toBeNull());
    expect(await screen.findByText("“Customers” moved to the trash")).toBeTruthy();
  });

  it("shows the board's header, owner column and the count per folder", async () => {
    const server = setup();
    addFolder(server.areas.dashboards, "f-sales", "Sales");
    addFolder(server.areas.dashboards, "f-orders", "Orders", { parentId: "f-sales" });
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: {},
      folderId: "f-orders",
      createdBy: TEST_USER.id,
      createdByName: TEST_USER.name,
    });
    addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: {},
      folderId: "f-sales",
      createdBy: "u7",
      createdByName: "Grace Hopper",
    });
    const gone = addAnalysis(server.areas.analyses, {
      title: "Old",
      datasourceId: PG_ID,
      query: {},
    });
    gone.deletedAt = Date.now();
    renderApp("/explore/saved");
    const crumbs = await screen.findByRole("navigation", { name: "Breadcrumbs" });
    expect(
      within(crumbs)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Explore", "Saved analyses"]);
    expect(within(crumbs).getByRole("link", { name: "Explore" }).getAttribute("href")).toBe(
      "/explore",
    );
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Owner" })).toBeTruthy();
    const row = within(table)
      .getAllByRole("row")
      .find((r) => within(r).queryByRole("link", { name: "Payments" }) !== null);
    expect(row?.querySelector(".analysis-row__owner")?.textContent).toBe("GHGrace Hopper");
    // A folder counts its subfolders too; the trash names its own count.
    const tree = screen.getByRole("tree");
    // The number is part of the folder's accessible name, as it is part of its visible text.
    await waitFor(() =>
      expect(within(tree).getByRole("treeitem", { name: "All analyses 2" })).toBeTruthy(),
    );
    expect(within(tree).getByRole("treeitem", { name: "Sales 2" })).toBeTruthy();
    expect(within(tree).getByRole("treeitem", { name: "Orders 1" })).toBeTruthy();
    const trash = screen.getByRole("link", { name: /Trash/ });
    expect(trash.textContent).toBe("Trash1");
    expect(trash.getAttribute("href")).toBe("/explore/saved/trash");
  });

  it("names the owner team as owner, and filters by it", async () => {
    const server = setup();
    server.areas.dashboards.teams = [
      { id: "t1", name: "Sales Team", member: true, maintainer: false },
    ];
    server.areas.dashboards.teamId = null;
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: {},
      createdBy: TEST_USER.id,
      createdByName: TEST_USER.name,
    });
    addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: {},
      createdBy: TEST_USER.id,
      createdByName: TEST_USER.name,
      ownerTeam: { id: "t1", name: "Sales Team" },
    });
    const { user, location } = renderApp("/explore/saved");
    const table = await screen.findByRole("table");
    const owner = (title: string) =>
      within(table)
        .getAllByRole("row")
        .find((r) => within(r).queryByRole("link", { name: title }) !== null)
        ?.querySelector(".analysis-row__owner")?.textContent;
    expect(owner("Payments")).toBe("STSales Team, owner team");
    expect(owner("Customers")).toMatch(/You$/);
    const filter = screen.getByRole("combobox", { name: "Owner" });
    await pickOption(user, filter, "Team Sales Team");
    await waitFor(() => expect(location().search).toEqual({ ownerTeam: "t1" }));
    const rows = () => within(screen.getByRole("table"));
    await waitFor(() => expect(rows().queryByRole("link", { name: "Customers" })).toBeNull());
    // "Me": what you created and no team owns.
    await pickOption(user, filter, "Me");
    await waitFor(() => expect(location().search).toEqual({ mine: true }));
    await waitFor(() => expect(rows().queryByRole("link", { name: "Payments" })).toBeNull());
    expect(rows().getByRole("link", { name: "Customers" })).toBeTruthy();
  });

  it("sorts what was opened last first, and opening records it", async () => {
    const server = setup();
    const first = addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
    });
    const second = addAnalysis(server.areas.analyses, {
      title: "Payments",
      datasourceId: PG_ID,
      query: {},
    });
    second.openedAt = Date.now() - 1000;
    const { user, location, view } = renderApp("/explore/saved");
    await screen.findByRole("table");
    await pickOption(user, screen.getByRole("combobox", { name: "Sort" }), "Last opened");
    await waitFor(() => expect(location().search).toEqual({ sort: "opened" }));
    const names = () =>
      within(screen.getByRole("table"))
        .getAllByRole("link")
        .filter((link) => link.classList.contains("analysis-row__name"))
        .map((link) => link.textContent);
    await waitFor(() => expect(names()).toEqual(["Payments", "Customers"]));
    view.unmount();
    // Opening it in Explore records the open for the caller.
    renderApp(`/explore?analysis=${first.id}`);
    expect(await screen.findByText("Grace")).toBeTruthy();
    await waitFor(() => expect(first.openedAt).not.toBeNull());
  });

  it("moves an analysis from another place into an empty folder", async () => {
    const server = setup();
    addFolder(server.areas.dashboards, "f-sales", "Sales");
    const elsewhere = addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: {},
    });
    const { user } = renderApp("/explore/saved?folder=f-sales");
    expect(await screen.findByRole("heading", { name: "No analyses in Sales yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Explore" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Move from another location" }));
    const dialog = await screen.findByRole("dialog", { name: "Move to Sales" });
    await user.click(await within(dialog).findByRole("button", { name: "Move “Customers” here" }));
    await waitFor(() => expect(elsewhere.folderId).toBe("f-sales"));
    expect(await screen.findByRole("link", { name: "Customers" })).toBeTruthy();
  });

  it("says how many matches the other places hold", async () => {
    const server = setup();
    addFolder(server.areas.dashboards, "f-sales", "Sales");
    addAnalysis(server.areas.analyses, { title: "Stock", datasourceId: PG_ID, query: {} });
    addAnalysis(server.areas.analyses, { title: "Stock 2", datasourceId: PG_ID, query: {} });
    const { user } = renderApp("/explore/saved?folder=f-sales&q=stock");
    expect(await screen.findByRole("heading", { name: "Nothing found for “stock”" })).toBeTruthy();
    expect(await screen.findByText(/There are 2 matches across all locations\./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Search all locations" }));
    expect(await screen.findByRole("link", { name: "Stock 2" })).toBeTruthy();
  });

  it("leads from the trash and an analysis's versions back by breadcrumbs", async () => {
    const server = setup();
    const stored = addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: {},
    });
    for (const [path, trail] of [
      ["/explore/saved/trash", ["Saved analyses", "Trash of analyses"]],
      [
        `/explore/saved/${stored.id}/versions`,
        ["Saved analyses", "Customers", "Versions of the analysis"],
      ],
    ] as const) {
      const { view } = renderApp(path);
      const crumbs = await screen.findByRole("navigation", { name: "Breadcrumbs" });
      await waitFor(() =>
        expect(
          within(crumbs)
            .getAllByRole("listitem")
            .map((item) => item.textContent),
        ).toEqual([...trail]),
      );
      expect(
        within(crumbs).getByRole("link", { name: "Saved analyses" }).getAttribute("href"),
      ).toBe("/explore/saved");
      view.unmount();
    }
  });
});

describe("a panel from a saved analysis", () => {
  function panel(id: string, title: string): PanelModel {
    return {
      id,
      type: "table",
      title,
      grid: { x: 0, y: 0, w: 12, h: 8 },
      targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM orders" } }],
      transformations: [],
      options: {},
      fieldConfig: {},
    };
  }

  it("picks an analysis with a live preview and links it into the panel", async () => {
    const server = setup();
    const stored = addDashboard(server.areas.dashboards, "d-main", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders")],
    });
    const analysis = addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
      description: "Everyone who bought",
    });
    const blocked = addAnalysis(server.areas.analyses, {
      title: "Team secrets",
      datasourceId: PG_ID,
      query: { sql: "SELECT 1" },
      teamOnly: true,
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(
      within(screen.getByRole("complementary", { name: "Dashboard tools" })).getByRole("button", {
        name: "Add",
      }),
    );
    await user.click(screen.getByRole("button", { name: "All" }));
    const editor = await screen.findByRole("region", { name: "New panel" });
    // How the panel begins: a new query by default.
    const start = within(editor).getByRole("group", { name: "How should the panel begin?" });
    expect(
      (within(start).getByRole("radio", { name: /New query/ }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(within(start).getByRole("radio", { name: /From saved analysis/ }));

    const picker = await within(editor).findByRole("region", { name: "Choose a saved analysis" });
    const options = await within(picker).findByRole("listbox", { name: "Analyses" });
    const secret = within(options).getByRole("option", { name: /Team secrets/ });
    expect(secret.getAttribute("aria-disabled")).toBe("true");
    expect(within(secret).getByText(/not allowed in this dashboard/)).toBeTruthy();
    expect(blocked.id).not.toBe(analysis.id);
    // The first one that can be used is chosen and runs as viewers would see it.
    expect(
      within(options)
        .getByRole("option", { name: /Customers/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(await within(picker).findByText("Grace")).toBeTruthy();
    expect(server.areas.analyses.runs.at(-1)?.id).toBe(analysis.id);
    expect(within(picker).getByText("Time range follows the dashboard")).toBeTruthy();
    const linked = within(picker).getByRole("radio", { name: /^Linked/ }) as HTMLInputElement;
    expect(linked.checked).toBe(true);
    await user.click(within(picker).getByRole("button", { name: "Use analysis" }));

    // Linked: the analysis named above its read-only queries.
    const header = await within(editor).findByRole("article", {
      name: "Linked analysis Customers",
    });
    expect(within(header).getByRole("link", { name: "Edit in Explore" })).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Unlink" })).toBeTruthy();
    expect(within(editor).getByRole("textbox", { name: "Panel title" })).toHaveProperty(
      "value",
      "Customers",
    );

    await user.click(within(editor).getByRole("button", { name: "Save dashboard…" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Save dashboard" })).getByRole("button", {
        name: "Save",
      }),
    );
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    const added = latest(stored).model.panels.find((p) => p.id !== "p1");
    // The slot names the analysis and holds no queries of its own.
    expect(added).toMatchObject({ analysisId: analysis.id, targets: [], transformations: [] });
  });

  it("links a search template with its inputs, and a draft binds and types them", async () => {
    const server = setup();
    addDashboard(server.areas.dashboards, "d-main", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders")],
    });
    addAnalysis(server.areas.analyses, {
      title: "Orders over $least",
      datasourceId: PG_ID,
      query: {
        pattern: {
          nodes: [{ id: "o", labels: ["Order"] }],
          edges: [],
          parameters: [{ name: "least", type: "float" }],
        },
      },
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(
      within(screen.getByRole("complementary", { name: "Dashboard tools" })).getByRole("button", {
        name: "Add",
      }),
    );
    await user.click(screen.getByRole("button", { name: "All" }));
    const editor = await screen.findByRole("region", { name: "New panel" });
    await user.click(within(editor).getByRole("radio", { name: /From saved analysis/ }));
    const picker = await within(editor).findByRole("region", { name: "Choose a saved analysis" });
    await within(picker).findByRole("option", { name: /Orders over/ });
    await user.click(within(picker).getByRole("button", { name: "Use analysis" }));

    // The template's inputs show under the linked analysis.
    await within(editor).findByRole("article", { name: "Linked analysis Orders over $least" });
    const from = await within(editor).findByRole("combobox", { name: "Value of least from" });
    await pickOption(user, from, "Fixed value");
    await user.type(within(editor).getByRole("textbox", { name: "Fixed value of least" }), "2.5");
    // The draft runs the template with the input bound under its name, in its declared type.
    await waitFor(() =>
      expect(server.areas.datasources.queries.at(-1)?.variables).toMatchObject({ least: 2.5 }),
    );
  });

  it("takes a copy instead, with the queries in the panel", async () => {
    const server = setup();
    const stored = addDashboard(server.areas.dashboards, "d-main", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders")],
    });
    addAnalysis(server.areas.analyses, {
      title: "Customers",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(
      within(screen.getByRole("complementary", { name: "Dashboard tools" })).getByRole("button", {
        name: "Add",
      }),
    );
    await user.click(screen.getByRole("button", { name: "All" }));
    const editor = await screen.findByRole("region", { name: "New panel" });
    await user.click(within(editor).getByRole("radio", { name: /From saved analysis/ }));
    const picker = await within(editor).findByRole("region", { name: "Choose a saved analysis" });
    await within(picker).findByText("Grace");
    await user.click(within(picker).getByRole("radio", { name: /^As a copy/ }));
    await user.click(within(picker).getByRole("button", { name: "Use analysis" }));
    expect(within(editor).queryByRole("article", { name: /Linked analysis/ })).toBeNull();
    await user.click(within(editor).getByRole("button", { name: "Save dashboard…" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Save dashboard" })).getByRole("button", {
        name: "Save",
      }),
    );
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    const added = latest(stored).model.panels.find((p) => p.id !== "p1");
    expect(added?.analysisId).toBeUndefined();
    expect(added?.targets).toEqual([
      { refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM customers" } },
    ]);
  });
});

describe("analyses in the command palette", () => {
  it("finds a saved analysis by name and opens it in Explore", async () => {
    const server = setup();
    const stored = addAnalysis(server.areas.analyses, {
      title: "Customers by city",
      datasourceId: PG_ID,
      query: { sql: "SELECT * FROM customers" },
    });
    const { user, location } = renderApp("/");
    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await user.paste("custom");
    const option = await within(dialog).findByRole("option", { name: /Customers by city/ });
    expect(option.textContent).toContain("Analysis");
    await user.click(option);
    await waitFor(() => expect(location().pathname).toBe("/explore"));
    expect(location().search).toEqual({ analysis: stored.id });
  });
});
