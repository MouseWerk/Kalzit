import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { pickOption } from "../../test/select";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { type DashboardModel, emptyModel, type PanelModel } from "./model";
import { addDashboard, addFolder, latest, type StoredDashboard } from "./test/fakeDashboards";
import { resolveTime } from "./timeRange";

/** Opens a panel's menu and picks an action, named as the old buttons were ("Edit “Orders”"). */
async function panelAction(user: ReturnType<typeof renderApp>["user"], name: string) {
  const title = /“(.*)”/.exec(name)?.[1] ?? "";
  const panel = await screen.findByRole("article", { name: title });
  await user.click(within(panel).getByRole("button", { name: `Panel menu of “${title}”` }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

/**
 * The dashboard power features (docs/api/dashboard-features.md) through the whole app against the
 * fake server: rows, repeats, annotations, links, panel time options, view modes, playlists,
 * library panels, the JSON model, import and export, copying panels and "save as".
 */

async function fill(user: ReturnType<typeof renderApp>["user"], field: HTMLElement, text: string) {
  await user.click(field);
  await user.paste(text);
}

async function replace(
  user: ReturnType<typeof renderApp>["user"],
  field: HTMLElement,
  text: string,
) {
  await user.clear(field);
  await user.paste(text);
}

function asRole(role: string) {
  return { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] };
}

function panel(id: string, title: string, extra: Partial<PanelModel> = {}): PanelModel {
  return {
    id,
    type: "table",
    title,
    grid: { x: 0, y: 0, w: 12, h: 8 },
    targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: `SELECT * FROM ${id}` } }],
    transformations: [],
    options: {},
    fieldConfig: {},
    ...extra,
  };
}

function setup(role: string, model: DashboardModel) {
  const server = installFakeServer({ signedIn: true, user: asRole(role) });
  addFolder(server.areas.dashboards, "f-ops", "Operations");
  const stored = addDashboard(server.areas.dashboards, "d-main", model, { folderId: "f-ops" });
  return { server, stored };
}

const article = (name: string | RegExp) => screen.getByRole("article", { name });

/** Opens the JSON model from the JSON section of the settings page. */
async function openJson(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const nav = await screen.findByRole("navigation", { name: "Settings sections" });
  await user.click(within(nav).getByRole("link", { name: "JSON" }));
  await user.click(await screen.findByRole("button", { name: "JSON model…" }));
}

/** Saves from the dashboard ("Save dashboard") or from its settings page ("Save…"). */
async function saveDashboard(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(screen.getByRole("button", { name: /^Save( dashboard|…)$/ }));
  await user.click(
    within(screen.getByRole("dialog", { name: "Save dashboard" })).getByRole("button", {
      name: "Save",
    }),
  );
}

describe("rows", () => {
  const withRows = (): DashboardModel => ({
    ...emptyModel("Main"),
    rows: [
      { id: "r1", title: "Details", collapsed: true },
      { id: "r2", title: "Costs", collapsed: false },
    ],
    panels: [
      panel("top", "Overview"),
      panel("p1", "Orders", { rowId: "r1" }),
      panel("p2", "Spend", { rowId: "r2" }),
    ],
  });

  it("opens and closes rows for viewers without saving, saved collapsed rows start closed", async () => {
    const { server } = setup("viewer", withRows());
    const { user } = renderApp("/dashboards/d-main");
    await screen.findByRole("article", { name: "Overview" });
    expect(screen.queryByRole("article", { name: "Orders" })).toBeNull();
    // A collapsed row's panels do not query.
    await waitFor(() => expect(server.areas.dashboards.panelQueries.length).toBeGreaterThan(0));
    expect(server.areas.dashboards.panelQueries.map((q) => q.panelId)).not.toContain("p1");
    const details = screen.getByRole("button", { name: /^Details/ });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    await user.click(details);
    expect(await screen.findByRole("article", { name: "Orders" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Costs" }));
    expect(screen.queryByRole("article", { name: "Spend" })).toBeNull();
    // Viewing changes nothing on the server.
    expect(server.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("adds a row, moves rows with the keyboard and saves their order and state", async () => {
    const { server, stored } = setup("editor", withRows());
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.click(screen.getByRole("button", { name: /^Row\s*Groups/ }));
    const handle = screen.getByRole("button", { name: "Move row “Details”" });
    // The way to move it is read with the handle, not only shown on hover.
    const hint = document.getElementById(handle.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toBe(
      "Drag, or use the up and down arrow keys, to move the row with its panels.",
    );
    handle.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByText("Row “Details” is now at position 2 of 3.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move row “Details”" }));
    // Collapsing in edit mode is saved.
    await user.click(screen.getByRole("button", { name: "Costs" }));
    await saveDashboard(user);
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    const rows = latest(stored).model.rows ?? [];
    expect(rows.map((r) => [r.title, r.collapsed])).toEqual([
      ["Costs", true],
      ["Details", true],
      ["Row 3", false],
    ]);
    expect(server.calls.at(-1)?.method).not.toBe("POST");
  });

  /** The labels of a context menu's items. */
  const labelsOf = (menu: HTMLElement) =>
    Array.from(menu.querySelectorAll('[role^="menuitem"]'), (item) =>
      (item.textContent ?? "").trim(),
    );

  it("gives a viewer a row menu that only opens and closes (board ContextMenus086, frame 4)", async () => {
    setup("viewer", withRows());
    const { user } = renderApp("/dashboards/d-main");
    const costs = await screen.findByRole("button", { name: "Costs" });
    expect(fireEvent.contextMenu(costs, { clientX: 10, clientY: 10 })).toBe(false);
    const menu = await screen.findByRole("menu", { name: "Costs, Row · 1 panel" });
    expect(labelsOf(menu)).toEqual(["CollapseEnter", "Expand all rows", "Collapse all rows"]);
    // Every row opens at once.
    await user.click(within(menu).getByRole("menuitem", { name: /Expand all rows/ }));
    expect(await screen.findByRole("article", { name: "Orders" })).toBeTruthy();
    expect(screen.getByRole("article", { name: "Spend" })).toBeTruthy();
    // From the keyboard on the header: Shift+F10, then a letter and Enter.
    costs.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    const again = await screen.findByRole("menu", { name: /^Costs, / });
    expect(again.getAttribute("data-via")).toBe("keyboard");
    const expandAll = within(again).getByRole("menuitem", { name: /Expand all rows/ });
    expect(expandAll.getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(costs);
  });

  // Kiosk and TV mark the whole dashboard as a place of the browser's menu.
  it("leaves a row header's right click to the browser in kiosk mode (D9)", async () => {
    setup("viewer", withRows());
    renderApp("/dashboards/d-main?kiosk=kiosk");
    const costs = await screen.findByRole("button", { name: "Costs" });
    expect(fireEvent.contextMenu(costs, { clientX: 10, clientY: 10 })).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("adds the header's buttons to a row's menu in edit mode", async () => {
    const { stored } = setup("editor", withRows());
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const details = await screen.findByRole("button", { name: /^Details/ });
    fireEvent.contextMenu(details);
    const menu = await screen.findByRole("menu", { name: /^Details, / });
    const labels = labelsOf(menu);
    expect(labels[0]).toMatch(/^Expand/);
    expect(labels).toEqual(
      expect.arrayContaining([
        "Edit…",
        expect.stringMatching(/^Move up.*already at the top/),
        expect.stringMatching(/^Move down/),
        "Delete…",
      ]),
    );
    expect(within(menu).getByRole("group", { name: "Move" })).toBeTruthy();
    expect(
      within(menu)
        .getByRole("menuitem", { name: /Move up/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.click(within(menu).getByRole("menuitem", { name: /Move down/ }));
    expect(await screen.findByText("Row “Details” is now at position 2 of 2.")).toBeTruthy();
    // Delete… asks first, as the header's button does.
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Details/ }));
    await user.click(
      within(await screen.findByRole("menu", { name: /^Details, / })).getByRole("menuitem", {
        name: /Delete…/,
      }),
    );
    expect(screen.getByRole("dialog", { name: "Remove row?" })).toBeTruthy();
    expect(stored.versions).toHaveLength(1);
  });

  it("removes a row and keeps its panels", async () => {
    const { stored } = setup("editor", withRows());
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Remove row “Details”" }));
    const dialog = screen.getByRole("dialog", { name: "Remove row?" });
    expect(within(dialog).getByText(/Its 1 panels stay/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove row" }));
    expect(await screen.findByRole("article", { name: "Orders" })).toBeTruthy();
    await saveDashboard(user);
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    const saved = latest(stored).model;
    expect(saved.rows?.map((r) => r.id)).toEqual(["r2"]);
    expect(saved.panels.find((p) => p.id === "p1")).not.toHaveProperty("rowId");
  });
});

describe("“All” of a variable", () => {
  const regions = (extra: Partial<DashboardModel["variables"][number]> = {}): DashboardModel => ({
    ...emptyModel("Main"),
    variables: [
      {
        name: "region",
        label: "Region",
        type: "custom",
        options: ["Nord", "Ost", "Sued"],
        multi: true,
        includeAll: true,
        ...extra,
      },
    ],
    panels: [panel("p1", "Orders")],
  });

  const sentRegion = (server: ReturnType<typeof setup>["server"]) =>
    server.areas.dashboards.panelQueries.at(-1)?.body.variables?.region;

  it("opens with “All” and sends every value as a list", async () => {
    const { server } = setup("viewer", regions());
    renderApp("/dashboards/d-main");
    expect(await screen.findByRole("button", { name: "Region: All" })).toBeTruthy();
    await waitFor(() => expect(sentRegion(server)).toEqual(["Nord", "Ost", "Sued"]));
  });

  it("sends the custom value for “All” as one value, and a pick leaves “All”", async () => {
    const { server } = setup("viewer", regions({ allValue: "%" }));
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Region: All" }));
    await waitFor(() => expect(sentRegion(server)).toBe("%"));
    const all = screen.getByRole("menuitemcheckbox", { name: "All" });
    expect(all.getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Ost" }));
    expect(screen.getByRole("button", { name: "Region: Ost" })).toBeTruthy();
    await waitFor(() => expect(sentRegion(server)).toEqual(["Ost"]));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "All" }));
    expect(screen.getByRole("button", { name: "Region: All" })).toBeTruthy();
    await waitFor(() => expect(sentRegion(server)).toBe("%"));
  });

  it("offers “All” first in a single-value list", async () => {
    const { server } = setup("viewer", regions({ multi: false }));
    const { user } = renderApp("/dashboards/d-main");
    const select = await screen.findByRole("combobox", { name: "Region" });
    expect(select).toHaveProperty("value", "$__all");
    await waitFor(() => expect(sentRegion(server)).toEqual(["Nord", "Ost", "Sued"]));
    await pickOption(user, select, "Sued");
    await waitFor(() => expect(sentRegion(server)).toBe("Sued"));
  });

  it("repeats a panel per value of “All”", async () => {
    setup("viewer", {
      ...regions(),
      panels: [panel("p1", "Orders", { repeat: { variable: "region", direction: "horizontal" } })],
    });
    renderApp("/dashboards/d-main");
    expect(await screen.findByRole("article", { name: "Orders: Sued" })).toBeTruthy();
    expect(screen.getByRole("article", { name: "Orders: Nord" })).toBeTruthy();
  });

  const jobs = (): DashboardModel => ({
    ...emptyModel("Main"),
    variables: [
      {
        name: "job",
        label: "Job",
        type: "query",
        datasourceId: PG_ID,
        query: { sql: "SELECT job FROM jobs" },
        multi: true,
        includeAll: true,
      },
    ],
    panels: [
      panel("p1", "Orders", {
        targets: [
          {
            refId: "A",
            datasourceId: PG_ID,
            query: { sql: "SELECT * FROM o WHERE job IN ($job)" },
          },
        ],
      }),
      panel("p2", "Plain"),
    ],
    links: [
      { type: "url", title: "Jobs", url: "https://example.org/jobs?job=$job" },
      { type: "url", title: "Docs", url: "https://example.org/docs" },
    ],
  });

  it("holds what uses a query variable at “All” until its options are there, then runs once", async () => {
    const { server } = setup("viewer", jobs());
    const fake = server.areas.dashboards;
    fake.variableOptions.job = [
      { value: "api", label: "api" },
      { value: "web", label: "web" },
    ];
    fake.holdOptions = true;
    renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    expect(within(orders).getByText("Waiting for the values of job for “All”.")).toBeTruthy();
    // A panel without the variable runs at once; the link with it waits too.
    await waitFor(() => expect(fake.panelQueries.map((q) => q.panelId)).toEqual(["p2"]));
    expect(screen.getByRole("link", { name: "Docs" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Jobs" })).toBeNull();
    act(() => fake.releaseOptions());
    await waitFor(() =>
      expect(
        fake.panelQueries.filter((q) => q.panelId === "p1").map((q) => q.body.variables?.job),
      ).toEqual([["api", "web"]]),
    );
    expect(await screen.findByRole("link", { name: "Jobs" })).toBeTruthy();
    expect(within(article("Orders")).queryByText(/Waiting for the values/)).toBeNull();
  });

  it("shows the options query's error on the panels that use the variable, never an empty list", async () => {
    const { server } = setup("viewer", jobs());
    const fake = server.areas.dashboards;
    fake.failingOptions.job = "connection refused";
    renderApp("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    const alert = await within(orders).findByRole("alert");
    expect(alert.textContent).toContain("The values of job for “All” could not be read:");
    expect(alert.textContent).toContain("The data source reported an error.");
    await waitFor(() => expect(fake.panelQueries.map((q) => q.panelId)).toContain("p2"));
    expect(fake.panelQueries.some((q) => q.panelId === "p1")).toBe(false);
  });

  it.each([
    ["kiosk mode", "/dashboards/d-main?kiosk=kiosk"],
    ["a panel shown alone", "/dashboards/d-main?viewPanel=p1"],
  ])("reads the options of “All” in %s too, where no filter bar shows", async (_, address) => {
    const { server } = setup("viewer", jobs());
    const fake = server.areas.dashboards;
    fake.variableOptions.job = [{ value: "api", label: "api" }];
    renderApp(address);
    await waitFor(() =>
      expect(
        fake.panelQueries.filter((q) => q.panelId === "p1").map((q) => q.body.variables?.job),
      ).toEqual([["api"]]),
    );
    expect(
      within(await screen.findByRole("article", { name: "Orders" })).queryByText(/Waiting/),
    ).toBeNull();
  });

  it("does not wait for ever on a query variable without a source", async () => {
    const model = jobs();
    const [job] = model.variables;
    if (job === undefined) throw new Error("no variable");
    model.variables = [{ ...job, datasourceId: "" }];
    setup("viewer", model);
    renderApp("/dashboards/d-main");
    const alert = await within(await screen.findByRole("article", { name: "Orders" })).findByRole(
      "alert",
    );
    expect(alert.textContent).toContain("The variable has no data source yet.");
  });

  it("takes a typed value where the variable allows it", async () => {
    const many = Array.from({ length: 3 }, (_, i) => `site-${i + 1}`);
    const { server } = setup("viewer", {
      ...emptyModel("Main"),
      variables: [
        {
          name: "site",
          type: "custom",
          options: many,
          current: ["site-1"],
          multi: true,
          allowCustom: true,
        },
      ],
      panels: [panel("p1", "Orders")],
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "site: site-1" }));
    await user.type(screen.getByRole("searchbox", { name: "Search values" }), "werk-9");
    await user.click(screen.getByRole("menuitem", { name: "Use “werk-9”" }));
    await waitFor(() =>
      expect(server.areas.dashboards.panelQueries.at(-1)?.body.variables?.site).toEqual([
        "werk-9",
        "site-1",
      ]),
    );
  });
});

describe("multi-value variable picker", () => {
  const regions = (current: string[]): DashboardModel => ({
    ...emptyModel("Main"),
    variables: [
      {
        name: "region",
        label: "Region",
        type: "custom",
        options: ["Nord", "Ost", "Sued", "West"],
        current,
        multi: true,
      },
    ],
    panels: [panel("p1", "Orders", { repeat: { variable: "region", direction: "horizontal" } })],
  });

  it("summarizes the value: one, a few and all", async () => {
    setup("viewer", regions(["Nord"]));
    const { user } = renderApp("/dashboards/d-main");
    const button = await screen.findByRole("button", { name: "Region: Nord" });
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.click(button);
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Ost" }));
    expect(screen.getByRole("button", { name: "Region: Nord, Ost" })).toBeTruthy();
    await user.click(screen.getByRole("menuitemcheckbox", { name: "West" }));
    expect(screen.getByRole("button", { name: "Region: Nord, Ost +1" })).toBeTruthy();
    // The menu stays open while values are toggled.
    expect(screen.getByRole("menu", { name: "Region" })).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "Select all" }));
    expect(screen.getByRole("button", { name: "Region: All" })).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "None" }));
    expect(screen.getByRole("button", { name: "Region: No value" })).toBeTruthy();
  });

  it("updates the variable: panels repeat per picked value, with the picks checked", async () => {
    setup("viewer", regions(["Nord"]));
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Region: Nord" }));
    const nord = screen.getByRole("menuitemcheckbox", { name: "Nord" });
    expect(nord.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemcheckbox", { name: "Ost" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Ost" }));
    expect(await screen.findByRole("article", { name: "Orders: Ost" })).toBeTruthy();
    await user.click(nord);
    await waitFor(() => expect(screen.queryByRole("article", { name: "Orders: Nord" })).toBeNull());
    expect(screen.getByRole("article", { name: "Orders: Ost" })).toBeTruthy();
  });

  it("works from the keyboard: arrows move, Space toggles, Escape closes and returns focus", async () => {
    setup("viewer", regions(["Nord"]));
    const { user } = renderApp("/dashboards/d-main");
    const button = await screen.findByRole("button", { name: "Region: Nord" });
    button.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Select all" }));
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemcheckbox", { name: "Ost" }));
    await user.keyboard(" ");
    expect(screen.getByRole("button", { name: "Region: Nord, Ost" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Region: Nord, Ost" }));
  });

  it("searches a long list", async () => {
    const many = Array.from({ length: 12 }, (_, i) => `site-${i + 1}`);
    setup("viewer", {
      ...emptyModel("Main"),
      variables: [
        { name: "site", type: "custom", options: many, current: ["site-1"], multi: true },
      ],
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "site: site-1" }));
    await user.type(screen.getByRole("searchbox", { name: "Search values" }), "site-12");
    expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(1);
  });

  it("reaches the search from the keyboard alone", async () => {
    const many = Array.from({ length: 12 }, (_, i) => `site-${i + 1}`);
    setup("viewer", {
      ...emptyModel("Main"),
      variables: [
        { name: "site", type: "custom", options: many, current: ["site-1"], multi: true },
      ],
    });
    const { user } = renderApp("/dashboards/d-main");
    const button = await screen.findByRole("button", { name: "site: site-1" });
    button.focus();
    await user.keyboard("{Enter}");
    const search = screen.getByRole("searchbox", { name: "Search values" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    await user.keyboard("site-1");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Select all" }));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(search);
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^site:/ }));
  });

  it("sends an empty list when no value is picked", async () => {
    const model = regions(["Nord"]);
    model.panels = [panel("p1", "Orders")];
    const { server } = setup("viewer", model);
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Region: Nord" }));
    await waitFor(() => expect(server.areas.dashboards.panelQueries.length).toBeGreaterThan(0));
    const before = server.areas.dashboards.panelQueries.length;
    await user.click(screen.getByRole("menuitem", { name: "None" }));
    await waitFor(() =>
      expect(server.areas.dashboards.panelQueries.length).toBeGreaterThan(before),
    );
    expect(server.areas.dashboards.panelQueries.at(-1)?.body.variables.region).toEqual([]);
  });
});

describe("repeats", () => {
  it("shows a panel once per selected value, each querying with its own value", async () => {
    const model: DashboardModel = {
      ...emptyModel("Main"),
      variables: [
        {
          name: "land",
          type: "custom",
          options: ["at", "de", "ch"],
          current: ["at", "de"],
          multi: true,
        },
      ],
      panels: [panel("p1", "Orders", { repeat: { variable: "land", direction: "horizontal" } })],
    };
    const { server } = setup("viewer", model);
    const { user } = renderApp("/dashboards/d-main");
    expect(await screen.findByRole("article", { name: "Orders: at" })).toBeTruthy();
    expect(screen.getByRole("article", { name: "Orders: de" })).toBeTruthy();
    await waitFor(() => expect(server.areas.dashboards.panelQueries.length).toBe(2));
    const sent = server.areas.dashboards.panelQueries.map((q) => q.body.variables.land).sort();
    expect(sent).toEqual(["at", "de"]);

    // Picking a third value adds a copy.
    await user.click(screen.getByRole("button", { name: "land: at, de" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "ch" }));
    expect(await screen.findByRole("article", { name: "Orders: ch" })).toBeTruthy();
  });

  it("repeats a whole row per value", async () => {
    const model: DashboardModel = {
      ...emptyModel("Main"),
      variables: [
        { name: "land", type: "custom", options: ["at", "de"], current: ["at", "de"], multi: true },
      ],
      rows: [{ id: "r1", title: "Land", collapsed: false, repeat: { variable: "land" } }],
      panels: [panel("p1", "Orders", { rowId: "r1" })],
    };
    setup("viewer", model);
    renderApp("/dashboards/d-main");
    expect(await screen.findByRole("region", { name: "Land: at" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Land: de" })).toBeTruthy();
    expect(screen.getAllByRole("article", { name: /Orders/ })).toHaveLength(2);
  });

  it("sets a repeat in the panel editor for a multi-value variable only", async () => {
    const model: DashboardModel = {
      ...emptyModel("Main"),
      variables: [
        { name: "land", type: "custom", options: ["at"], multi: true },
        { name: "one", type: "custom", options: ["x"] },
      ],
      panels: [panel("p1", "Orders")],
    };
    const { stored } = setup("editor", model);
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Edit “Orders”");
    const dialog = await screen.findByRole("region", { name: "Edit panel" });
    const repeat = within(dialog).getByRole("combobox", { name: "Repeat for each value of" });
    expect(within(repeat).queryByRole("option", { name: "one" })).toBeNull();
    await pickOption(user, repeat, "land");
    await pickOption(user, within(dialog).getByRole("combobox", { name: "Copies" }), "vertical");
    await user.click(within(dialog).getByRole("button", { name: "Back to dashboard" }));
    await saveDashboard(user);
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    expect(latest(stored).model.panels[0]?.repeat).toEqual({
      variable: "land",
      direction: "vertical",
    });
  });
});

describe("annotations", () => {
  const timeModel = (): DashboardModel => ({
    ...emptyModel("Main"),
    panels: [
      {
        ...panel("p1", "Load"),
        type: "timeseries",
        targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT time, load FROM t" } }],
      },
    ],
  });

  it("shows written annotations on time panels and lets writers add one", async () => {
    const { server } = setup("editor", timeModel());
    server.areas.dashboardFeatures.annotations.push({
      id: "a1",
      dashboardId: "d-main",
      panelId: null,
      time: Date.now() - 3_600_000,
      timeEnd: null,
      text: "Release 2.1",
      tags: ["deploy"],
      version: 1,
    });
    const { user } = renderApp("/dashboards/d-main");
    const mark = await screen.findByRole("button", { name: /Annotation at .*: Release 2\.1/ });
    await user.click(mark);
    let dialog = screen.getByRole("dialog", { name: "Change annotation" });
    expect(within(dialog).getByRole("textbox", { name: "Text" })).toHaveProperty(
      "value",
      "Release 2.1",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await panelAction(user, "Annotate “Load”");
    dialog = screen.getByRole("dialog", { name: "Add annotation" });
    await fill(user, within(dialog).getByRole("textbox", { name: "Text" }), "Wartung");
    await fill(user, within(dialog).getByRole("textbox", { name: /Tags/ }), "ops, nacht");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations).toHaveLength(2));
    const added = server.areas.dashboardFeatures.annotations[1];
    expect(added).toMatchObject({ text: "Wartung", tags: ["ops", "nacht"], panelId: "p1" });
    expect(await screen.findByRole("button", { name: /Annotation at .*: Wartung/ })).toBeTruthy();
  });

  it("adds an annotation with the A key in the chart's keyboard readout", async () => {
    const { server } = setup("editor", timeModel());
    const { user } = renderApp("/dashboards/d-main");
    const plot = await within(await screen.findByRole("article", { name: "Load" })).findByRole(
      "group",
      {
        name: "Load",
      },
    );
    plot.focus();
    await user.keyboard("a");
    const dialog = await screen.findByRole("dialog", { name: "Add annotation" });
    await fill(user, within(dialog).getByRole("textbox", { name: "Text" }), "Spitze");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations).toHaveLength(1));
    // The keyboard readout starts in the middle of the plot: the annotation is at the middle
    // of the panel's range, to the millisecond the chart computed, not rounded to a minute.
    const range = server.areas.dashboards.panelQueries[0]?.body.timeRange ?? { from: 0, to: 0 };
    const added = server.areas.dashboardFeatures.annotations[0];
    expect(Math.abs((added?.time ?? 0) - (range.from + range.to) / 2)).toBeLessThan(1000);
  });

  it("adds an annotation where Ctrl+click points on the chart", async () => {
    const { server } = setup("editor", timeModel());
    renderApp("/dashboards/d-main");
    const plot = await within(await screen.findByRole("article", { name: "Load" })).findByRole(
      "group",
      { name: "Load" },
    );
    // At the plot's left edge (the value axis ends there; a click on the axis counts as the edge).
    fireEvent.click(plot, { ctrlKey: true, clientX: 56 });
    const dialog = await screen.findByRole("dialog", { name: "Add annotation" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Text" }), {
      target: { value: "Klick" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations).toHaveLength(1));
    const range = server.areas.dashboards.panelQueries[0]?.body.timeRange ?? { from: 0, to: 0 };
    const added = server.areas.dashboardFeatures.annotations[0];
    expect(Math.abs((added?.time ?? 0) - range.from)).toBeLessThan(1000);
    // A plain click only focuses the chart.
    fireEvent.click(plot, { clientX: 56 });
    expect(screen.queryByRole("dialog", { name: "Add annotation" })).toBeNull();
  });

  it("shows a shifted panel's annotations, which lie outside the dashboard's range", async () => {
    const model = timeModel();
    const shifted = { ...(model.panels[0] as PanelModel), timeShift: "1d" };
    model.panels = [shifted];
    const { server } = setup("editor", model);
    const { user } = renderApp("/dashboards/d-main");
    const plot = await within(await screen.findByRole("article", { name: "Load" })).findByRole(
      "group",
      { name: "Load" },
    );
    plot.focus();
    await user.keyboard("a");
    const dialog = await screen.findByRole("dialog", { name: "Add annotation" });
    await fill(user, within(dialog).getByRole("textbox", { name: "Text" }), "Gestern");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations).toHaveLength(1));
    // A day back: before the dashboard's own range starts, and still drawn on the panel.
    expect(server.areas.dashboardFeatures.annotations[0]?.time ?? 0).toBeLessThan(
      Date.now() - 20 * 3_600_000,
    );
    expect(await screen.findByRole("button", { name: /Annotation at .*: Gestern/ })).toBeTruthy();
  });

  it("keeps a stored time's precision and retries after someone else changed it", async () => {
    const { server } = setup("editor", timeModel());
    const exact = Date.now() - 3_600_000 + 123;
    server.areas.dashboardFeatures.annotations.push({
      id: "a1",
      dashboardId: "d-main",
      panelId: null,
      time: exact,
      timeEnd: null,
      text: "Release",
      tags: [],
      version: 1,
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /Annotation at .*: Release/ }));
    let dialog = screen.getByRole("dialog", { name: "Change annotation" });
    // Someone else changes it meanwhile.
    const stored = server.areas.dashboardFeatures.annotations[0];
    if (stored !== undefined) {
      stored.text = "Release 2";
      stored.version = 2;
    }
    await replace(user, within(dialog).getByRole("textbox", { name: "Text" }), "Release 1.1");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText(/The dialog now shows what is stored/)).toBeTruthy();
    expect(within(dialog).getByRole("textbox", { name: "Text" })).toHaveProperty(
      "value",
      "Release 2",
    );
    await replace(user, within(dialog).getByRole("textbox", { name: "Text" }), "Release 2.1");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations[0]?.version).toBe(3));
    const patch = server.calls.filter((c) => c.method === "PATCH").at(-1);
    // Only the text changed: no time is sent, so the stored one keeps its milliseconds.
    expect(patch?.body).toEqual({ version: 2, text: "Release 2.1", tags: [] });
    expect(server.areas.dashboardFeatures.annotations[0]?.time).toBe(exact);
    dialog = screen.queryByRole("dialog", { name: "Change annotation" }) as HTMLElement;
    expect(dialog).toBeNull();
  });

  it("takes back a deleted annotation with Undo, with its span and panel", async () => {
    const { server } = setup("editor", timeModel());
    const start = Date.now() - 3_600_000;
    server.areas.dashboardFeatures.annotations.push({
      id: "a1",
      dashboardId: "d-main",
      panelId: "p1",
      time: start,
      timeEnd: start + 600_000,
      text: "Release 2.1",
      tags: ["deploy"],
      version: 1,
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /Annotation at .*: Release 2\.1/ }));
    const dialog = screen.getByRole("dialog", { name: "Change annotation" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations).toHaveLength(0));
    expect(await screen.findByText("Annotation deleted.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.annotations).toHaveLength(1));
    expect(server.areas.dashboardFeatures.annotations[0]).toMatchObject({
      text: "Release 2.1",
      tags: ["deploy"],
      panelId: "p1",
      time: start,
      timeEnd: start + 600_000,
    });
  });

  it("shows annotations read-only to viewers, and nothing to add", async () => {
    const { server } = setup("viewer", timeModel());
    server.areas.dashboardFeatures.annotations.push({
      id: "a1",
      dashboardId: "d-main",
      panelId: null,
      time: Date.now() - 3_600_000,
      timeEnd: null,
      text: "Release",
      tags: [],
      version: 1,
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /Annotation at .*: Release/ }));
    const dialog = screen.getByRole("dialog", { name: "Annotation" });
    expect(within(dialog).getByText("Release")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Delete" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("button", { name: /^Annotate/ })).toBeNull();
  });

  it("reads the dashboard's own range first, so a wide panel range never crowds it out", async () => {
    const model = timeModel();
    const wide = {
      ...(model.panels[0] as PanelModel),
      id: "p2",
      title: "Monat",
      timeFrom: "now-30d",
    };
    model.panels = [...model.panels, { ...wide, grid: { x: 12, y: 0, w: 12, h: 8 } }];
    const { server } = setup("viewer", model);
    const old = Date.now() - 20 * 24 * 3_600_000;
    for (let i = 0; i < 1100; i++) {
      server.areas.dashboardFeatures.annotations.push({
        id: `old-${String(i).padStart(4, "0")}`,
        dashboardId: "d-main",
        // For a panel not on this dashboard: fetched like the others, but drawn by no panel, so
        // the test does not render a thousand marks.
        panelId: "p-elsewhere",
        time: old + i,
        timeEnd: null,
        text: `Alt ${i}`,
        tags: [],
        version: 1,
      });
    }
    server.areas.dashboardFeatures.annotations.push({
      id: "recent",
      dashboardId: "d-main",
      panelId: null,
      time: Date.now() - 3_600_000,
      timeEnd: null,
      text: "Neueste",
      tags: [],
      version: 1,
    });
    renderApp("/dashboards/d-main");
    const load = await screen.findByRole("article", { name: "Load" });
    expect(
      await within(load).findByRole("button", { name: /Annotation at .*: Neueste/ }),
    ).toBeTruthy();
    // The wide panel's own range was read on its own, page by page up to the limit.
    await waitFor(() =>
      expect(
        server.areas.dashboardFeatures.annotationListRequests.filter(
          (r) => r.to - r.from > 7 * 24 * 3_600_000,
        ),
      ).toHaveLength(5),
    );
    // Six hours for the dashboard, and 30 calendar days for the wide panel: 30 times 24 hours,
    // or an hour more or less when a daylight saving change lies in between.
    const requests = server.areas.dashboardFeatures.annotationListRequests;
    const kinds = new Set(
      requests.map((r) =>
        r.from === r.to - 6 * 3_600_000
          ? "dashboard"
          : r.from === resolveTime("now-30d", r.to)
            ? "panel"
            : "other",
      ),
    );
    expect(kinds).toEqual(new Set(["dashboard", "panel"]));
  });

  it("asks for annotation times to the second, and keeps a new mark's exact time", async () => {
    // Seven seconds past a minute: an input on a full minute reports its value without ":00".
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Math.floor(Date.now() / 60_000) * 60_000 + 7_000);
    onTestFinished(() => {
      vi.useRealTimers();
    });
    setup("editor", timeModel());
    const { user } = renderApp("/dashboards/d-main");
    await panelAction(user, "Annotate “Load”");
    const dialog = screen.getByRole("dialog", { name: "Add annotation" });
    const time = within(dialog).getByLabelText("Time");
    expect(time.getAttribute("step")).toBe("1");
    expect((time as HTMLInputElement).value).toMatch(/T\d{2}:\d{2}:\d{2}$/);
    await user.click(within(dialog).getByRole("checkbox", { name: "Spans a period of time" }));
    expect(within(dialog).getByLabelText("End").getAttribute("step")).toBe("1");
  });

  it("runs annotation queries through the dashboard and draws their rows", async () => {
    const model = timeModel();
    model.annotations = [
      {
        id: "rel",
        name: "Releases",
        datasourceId: PG_ID,
        query: { sql: "SELECT time FROM releases" },
        enabled: true,
      },
      {
        id: "off",
        name: "Off",
        datasourceId: PG_ID,
        query: { sql: "SELECT time FROM x" },
        enabled: false,
      },
    ];
    const { server } = setup("viewer", model);
    renderApp("/dashboards/d-main");
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /Annotation at .*: Releases/ }).length,
      ).toBeGreaterThan(0),
    );
    expect(server.areas.dashboardFeatures.annotationQueryRequests.map((r) => r.queryId)).toEqual([
      "rel",
    ]);
  });
});

describe("links", () => {
  it("fills variables into dashboard and data links and drops links that would not be safe", async () => {
    const model: DashboardModel = {
      ...emptyModel("Main"),
      variables: [{ name: "land", type: "custom", options: ["at", "de"] }],
      links: [
        { type: "url", title: "Wiki", url: "https://wiki.example/$land" },
        // Stored by an older or foreign client; the browser checks again after filling in.
        { type: "url", title: "Evil", url: "javascript:alert(1)" },
        { type: "dashboards", tag: "sales", title: "More sales" },
      ],
      panels: [
        panel("p1", "Orders", {
          links: [{ title: "Details", url: "/dashboards/x?land=$land", newTab: true }],
        }),
      ],
    };
    const { server } = setup("viewer", model);
    addDashboard(server.areas.dashboards, "d-other", {
      ...emptyModel("Sales EU"),
      tags: ["Sales"],
    });
    const { user } = renderApp("/dashboards/d-main");
    // The one that is not safe is left out, so two links remain: both sit in the bar.
    const wiki = await screen.findByRole("link", { name: "Wiki" });
    expect(wiki.getAttribute("href")).toBe("https://wiki.example/at");
    expect(screen.queryByRole("link", { name: "Evil" })).toBeNull();
    // Data links are in the panel's menu.
    await user.click(
      within(article("Orders")).getByRole("button", { name: "Panel menu of “Orders”" }),
    );
    const details = await screen.findByRole("menuitem", { name: "Details" });
    expect(details.getAttribute("href")).toBe("/dashboards/x?land=at");
    expect(details.getAttribute("target")).toBe("_blank");
    expect(details.getAttribute("rel")).toBe("noopener noreferrer");
    await user.keyboard("{Escape}");
    await pickOption(user, screen.getByRole("combobox", { name: "land" }), "de");
    expect(screen.getByRole("link", { name: "Wiki" }).getAttribute("href")).toBe(
      "https://wiki.example/de",
    );
    await user.click(screen.getByText("More sales"));
    expect(await screen.findByRole("link", { name: "Sales EU" })).toBeTruthy();
  });

  it("takes variable values from the address, as a data link of another dashboard sets them", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      variables: [
        { name: "land", type: "custom", options: ["at", "de"] },
        { name: "kunde", type: "textbox", current: "1" },
        { name: "fix", type: "constant", current: "own" },
      ],
      links: [{ type: "url", title: "Wiki", url: "https://wiki.example/$land/$kunde/$fix" }],
    });
    const { location } = renderApp(
      "/dashboards/d-main?from=now-6h&var-land=de&var-kunde=007&var-kunde=008&var-fix=other&var-unknown=x",
    );
    const wiki = await screen.findByRole("link", { name: "Wiki" });
    // Text stays text ("007"), a single-value variable takes the first of several, and a
    // constant keeps the dashboard's own value.
    expect(wiki.getAttribute("href")).toBe("https://wiki.example/de/007/own");
    expect((screen.getByRole("combobox", { name: "land" }) as HTMLSelectElement).value).toBe("de");
    // Taken once: the address no longer names them, the rest of it stays.
    await waitFor(() => expect(location().searchStr).not.toContain("var-"));
    expect(location().searchStr).toContain("from=now-6h");
  });

  it("takes the values of a new address also on a dashboard seen before and on the same one", async () => {
    const { server } = setup("viewer", {
      ...emptyModel("Main"),
      variables: [{ name: "land", type: "custom", options: ["at", "de", "ch"] }],
      links: [{ type: "url", title: "Wiki", url: "https://wiki.example/$land" }],
    });
    addDashboard(server.areas.dashboards, "d-other", emptyModel("Other"));
    const { app, user } = renderApp("/dashboards/d-main");
    const href = async () =>
      (await screen.findByRole("link", { name: "Wiki" })).getAttribute("href");
    expect(await href()).toBe("https://wiki.example/at");
    // A pick of the viewer's own, kept for this dashboard.
    await pickOption(user, screen.getByRole("combobox", { name: "land" }), "ch");
    expect(await href()).toBe("https://wiki.example/ch");

    // A -> B -> A with a value in the address: the address wins over the earlier pick.
    await act(() => app.router.navigate({ href: "/dashboards/d-other" }));
    await screen.findByRole("heading", { name: "Other" });
    await act(() => app.router.navigate({ href: "/dashboards/d-main?var-land=de" }));
    await waitFor(async () => expect(await href()).toBe("https://wiki.example/de"));

    // A link to the same dashboard, without a new view.
    await act(() => app.router.navigate({ href: "/dashboards/d-main?var-land=at" }));
    await waitFor(async () => expect(await href()).toBe("https://wiki.example/at"));
    // A later pick stays: the taken address does not apply again.
    await pickOption(user, screen.getByRole("combobox", { name: "land" }), "ch");
    expect(await href()).toBe("https://wiki.example/ch");
  });

  it("leaves a fixed-values variable as stored when the address names a value it does not offer", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      variables: [
        { name: "land", type: "custom", options: ["at", "de"] },
        { name: "hosts", type: "custom", options: ["a", "b", "c"], multi: true, current: ["a"] },
      ],
      links: [{ type: "url", title: "Wiki", url: "https://wiki.example/$land/$hosts" }],
    });
    renderApp("/dashboards/d-main?var-land=xx&var-hosts=c&var-hosts=zz&var-hosts=b");
    const wiki = await screen.findByRole("link", { name: "Wiki" });
    // `xx` is no option of $land, so it opens with its first; $hosts takes its options only.
    expect(wiki.getAttribute("href")).toBe("https://wiki.example/at/c,b");
  });

  it("keeps up to two links in the bar and counts only the ones that are shown", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      links: [
        { type: "url", title: "Wiki", url: "https://wiki.example/a" },
        { type: "url", title: "Evil", url: "javascript:alert(1)" },
        { type: "url", title: "Docs", url: "https://docs.example/a" },
      ],
    });
    renderApp("/dashboards/d-main");
    expect(await screen.findByRole("link", { name: "Wiki" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Docs" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Links" })).toBeNull();
  });

  it("returns focus to the Links button when the menu closes with Escape", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      links: [1, 2, 3].map((n) => ({
        type: "url" as const,
        title: `Doc ${n}`,
        url: `https://docs.example/${n}`,
      })),
    });
    const { user } = renderApp("/dashboards/d-main");
    const button = await screen.findByRole("button", { name: "Links" });
    await user.click(button);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Doc 1" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("refuses a link address that is not web, mail or local in the settings", async () => {
    const { stored } = setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const nav = await screen.findByRole("navigation", { name: "Settings sections" });
    await user.click(within(nav).getByRole("link", { name: "Links" }));
    const links = await screen.findByRole("region", { name: "Links" });
    await user.click(within(links).getByRole("button", { name: "Add link" }));
    await fill(user, within(links).getByRole("textbox", { name: "Label" }), "Böse");
    await replace(
      user,
      within(links).getByRole("textbox", { name: /^Address/ }),
      "javascript:alert(1)",
    );
    // Saving stops at the problem and shows it in its section.
    await user.click(screen.getByRole("button", { name: "Save…" }));
    expect(screen.queryByRole("dialog", { name: "Save dashboard" })).toBeNull();
    expect(
      within(links).getByText("The address must start with https://, http://, mailto: or /."),
    ).toBeTruthy();
    await replace(
      user,
      within(links).getByRole("textbox", { name: /^Address/ }),
      "https://kalzit.example/",
    );
    await user.click(within(nav).getByRole("link", { name: "General" }));
    const general = await screen.findByRole("region", { name: "General" });
    await fill(user, within(general).getByRole("textbox", { name: /^Tags/ }), "sales, eu");
    await saveDashboard(user);
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    expect(latest(stored).model.links).toEqual([
      { type: "url", title: "Böse", url: "https://kalzit.example/" },
    ]);
    expect(latest(stored).model.tags).toEqual(["sales", "eu"]);
  });
});

describe("panel time options", () => {
  it("queries a panel with its own range and shift and says so in its header", async () => {
    const model: DashboardModel = {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders", { timeFrom: "now-24h", timeShift: "1d" })],
    };
    const { server } = setup("viewer", model);
    renderApp("/dashboards/d-main");
    const card = await screen.findByRole("article", { name: "Orders" });
    expect(within(card).getByText("Last 24h, shifted by 1d")).toBeTruthy();
    await waitFor(() => expect(server.areas.dashboards.panelQueries).toHaveLength(1));
    const { from, to } = server.areas.dashboards.panelQueries[0]?.body.timeRange ?? {
      from: 0,
      to: 0,
    };
    // 24 hours ending this time yesterday (23 or 25 hours ago across a daylight saving change).
    expect(to - from).toBe(24 * 3_600_000);
    expect(Math.abs(to - (resolveTime("now-1d", Date.now()) ?? 0))).toBeLessThan(60_000);
  });

  it("refuses an own range that is not relative to now", async () => {
    setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Edit “Orders”");
    const dialog = await screen.findByRole("region", { name: "Edit panel" });
    await user.click(within(dialog).getByRole("button", { name: /Query options/ }));
    await fill(user, within(dialog).getByRole("textbox", { name: /Own time range/ }), "yesterday");
    expect(within(dialog).getByText(/Enter a range relative to now/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Save dashboard…" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

describe("view modes", () => {
  it("hides the chrome in kiosk mode and leaves it with Escape", async () => {
    setup("viewer", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user, location } = renderApp("/dashboards/d-main?kiosk=kiosk");
    expect(await screen.findByRole("article", { name: "Orders" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1, name: "Main" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(location().search).not.toHaveProperty("kiosk"));
    expect(await screen.findByRole("heading", { level: 1, name: "Main" })).toBeTruthy();
  });

  it("offers a visible way out of kiosk mode to mouse and touch, hidden when idle", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup("viewer", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
      const { user, location } = renderApp("/dashboards/d-main?kiosk=kiosk");
      const exit = await screen.findByRole("button", { name: "Leave full screen" });
      const view = exit.closest(".dashboard") as HTMLElement;
      expect(view.classList.contains("dashboard--idle")).toBe(false);
      vi.advanceTimersByTime(5000);
      await waitFor(() => expect(view.classList.contains("dashboard--idle")).toBe(true));
      fireEvent.pointerDown(window);
      await waitFor(() => expect(view.classList.contains("dashboard--idle")).toBe(false));
      await user.click(exit);
      await waitFor(() => expect(location().search).not.toHaveProperty("kiosk"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("enters TV mode from the menu and hides the controls after a while", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup("viewer", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
      const { user, location } = renderApp("/dashboards/d-main");
      await user.click(await screen.findByRole("button", { name: "View" }));
      await user.click(screen.getByRole("menuitem", { name: "TV mode" }));
      await waitFor(() => expect(location().search).toMatchObject({ kiosk: "tv" }));
      const bar = screen
        .getByRole("button", { name: "Leave full screen" })
        .closest(".dashboard") as HTMLElement;
      expect(bar.classList.contains("dashboard--idle")).toBe(false);
      vi.advanceTimersByTime(5000);
      await waitFor(() => expect(bar.classList.contains("dashboard--idle")).toBe(true));
      fireEvent.pointerMove(window);
      await waitFor(() => expect(bar.classList.contains("dashboard--idle")).toBe(false));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps help and search over a panel shown alone, and Escape closes the top layer first", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders"), panel("p2", "Spend", { grid: { x: 12, y: 0, w: 12, h: 8 } })],
    });
    const { user, location } = renderApp("/dashboards/d-main?viewPanel=p1");
    expect(await screen.findByRole("article", { name: "Orders" })).toBeTruthy();
    await user.keyboard("?");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // That Escape closed the help; the panel is still shown alone.
    expect(location().search).toMatchObject({ viewPanel: "p1" });
    await user.keyboard("/");
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(location().search).toMatchObject({ viewPanel: "p1" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(location().search).not.toHaveProperty("viewPanel"));
  });

  it("keeps only help and Escape in kiosk mode: no search, no palette", async () => {
    setup("viewer", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user, location } = renderApp("/dashboards/d-main?kiosk=kiosk");
    expect(await screen.findByRole("button", { name: "Leave full screen" })).toBeTruthy();
    await user.keyboard("/");
    await user.keyboard("{Control>}k{/Control}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard("?");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The help closed; kiosk mode is still on.
    expect(location().search).toMatchObject({ kiosk: "kiosk" });
    expect(screen.getByRole("button", { name: "Leave full screen" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(location().search).not.toHaveProperty("kiosk"));
  });

  it("shows one panel alone and returns", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders"), panel("p2", "Spend", { grid: { x: 12, y: 0, w: 12, h: 8 } })],
    });
    const { user, location } = renderApp("/dashboards/d-main");
    await panelAction(user, "View “Orders” alone");
    await waitFor(() => expect(location().search).toMatchObject({ viewPanel: "p1" }));
    expect(screen.queryByRole("article", { name: "Spend" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to the dashboard “Main”" }));
    expect(await screen.findByRole("article", { name: "Spend" })).toBeTruthy();
  });

  it("puts a panel shown alone in one row: the way back, its title, the range and its menu", async () => {
    setup("viewer", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    renderApp("/dashboards/d-main?viewPanel=p1");
    const card = await screen.findByRole("article", { name: "Orders" });
    const back = screen.getByRole("button", { name: "Back to the dashboard “Main”" });
    const row = back.closest(".dash-toolbar");
    if (!(row instanceof HTMLElement)) throw new Error("no row");
    // The panel's title is the view's heading, in the row; the card has no header of its own.
    expect(within(row).getByRole("heading", { level: 1, name: "Orders" })).toBeTruthy();
    expect(card.querySelector(".panel-card__header")).toBeNull();
    expect(within(row).getByRole("button", { name: /^Time range/ })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Panel menu of “Orders”" })).toBeTruthy();
    // A viewer may not edit: no "Edit"; the dashboard's Share, "View" and Edit give way.
    expect(within(row).queryByRole("button", { name: "Edit “Orders”" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "Share" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "View" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "Edit" })).toBeNull();
    // The trail names the dashboard, which leads back, and the panel.
    const trail = screen.getByRole("navigation", { name: "Breadcrumbs" });
    expect(within(trail).getByRole("link", { name: "Main" })).toBeTruthy();
    expect(within(trail).getByText("Orders").getAttribute("aria-current")).toBe("page");
  });

  it("offers Edit for the panel in the row to those who may edit the dashboard", async () => {
    setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user, location } = renderApp("/dashboards/d-main?viewPanel=p1");
    await screen.findByRole("article", { name: "Orders" });
    const back = screen.getByRole("button", { name: "Back to the dashboard “Main”" });
    const row = back.closest(".dash-toolbar");
    if (!(row instanceof HTMLElement)) throw new Error("no row");
    expect(within(row).queryByRole("button", { name: "Share" })).toBeNull();
    await user.click(within(row).getByRole("button", { name: "Edit “Orders”" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit"));
  });

  it("leaves a panel opened from an address in place: Back does not show it again", async () => {
    setup("viewer", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders"), panel("p2", "Spend", { grid: { x: 12, y: 0, w: 12, h: 8 } })],
    });
    const { app, user, location } = renderApp("/dashboards/d-main?viewPanel=p1");
    await screen.findByRole("heading", { level: 1, name: "Orders" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(location().search).not.toHaveProperty("viewPanel"));
    expect(location().pathname).toBe("/dashboards/d-main");
    const orders = await screen.findByRole("article", { name: "Orders" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(orders).getByRole("button", { name: "Panel menu of “Orders”" }),
      ),
    );
    // The view's entry was replaced, not kept behind the dashboard's.
    act(() => app.router.history.back());
    await new Promise((done) => setTimeout(done, 50));
    expect(location().search).not.toHaveProperty("viewPanel");
    expect(screen.getByRole("article", { name: "Spend" })).toBeTruthy();
  });

  it.each([
    ["Escape", "escape"],
    ["V", "v"],
    ["the browser's Back", "back"],
  ])("leaves a panel shown alone with %s, the focus back on that panel", async (_, way) => {
    setup("viewer", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders"), panel("p2", "Spend", { grid: { x: 12, y: 0, w: 12, h: 8 } })],
    });
    const { app, user, location } = renderApp("/dashboards/d-main");
    await panelAction(user, "View “Spend” alone");
    await waitFor(() => expect(location().search).toMatchObject({ viewPanel: "p2" }));
    await screen.findByRole("heading", { level: 1, name: "Spend" });
    if (way === "escape") {
      await user.keyboard("{Escape}");
    } else if (way === "v") {
      await user.keyboard("v");
    } else {
      act(() => app.router.history.back());
    }
    await waitFor(() => expect(location().search).not.toHaveProperty("viewPanel"));
    const spend = await screen.findByRole("article", { name: "Spend" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(spend).getByRole("button", { name: "Panel menu of “Spend”" }),
      ),
    );
    // The view is an entry of its own: leaving went back to the dashboard's, so Forward shows
    // the panel alone again.
    act(() => app.router.history.forward());
    await waitFor(() => expect(location().search).toMatchObject({ viewPanel: "p2" }));
  });
});

describe("playlists", () => {
  it("creates a playlist and plays it, stepping through the dashboards", async () => {
    const { server } = setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    addDashboard(server.areas.dashboards, "d-second", { ...emptyModel("Second"), tags: ["wall"] });
    const { user, location } = renderApp("/dashboards/playlists");
    await user.click(await screen.findByRole("button", { name: "New playlist" }));
    const dialog = screen.getByRole("dialog", { name: "New playlist" });
    await fill(user, within(dialog).getByRole("textbox", { name: "Name" }), "Empfang");
    await user.click(await within(dialog).findByRole("button", { name: "Add “Main”" }));
    await fill(user, within(dialog).getByRole("textbox", { name: "Tag" }), "wall");
    await user.click(within(dialog).getByRole("button", { name: "Add tag" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.playlists).toHaveLength(1));
    expect(server.areas.dashboardFeatures.playlists[0]).toMatchObject({
      name: "Empfang",
      intervalSeconds: 60,
      items: [
        { type: "dashboard", dashboardId: "d-main" },
        { type: "tag", tag: "wall" },
      ],
    });

    await user.click(await screen.findByRole("link", { name: "Play “Empfang”" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Main" })).toBeTruthy();
    expect(screen.getByText("1 of 2")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Second" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/playlists"));
  });

  it("lets viewers play but not change playlists", async () => {
    const { server } = setup("viewer", emptyModel("Main"));
    server.areas.dashboardFeatures.playlists.push({
      id: "pl1",
      name: "Wand",
      intervalSeconds: 30,
      items: [{ type: "dashboard", dashboardId: "d-main" }],
      version: 1,
    });
    renderApp("/dashboards/playlists");
    expect(await screen.findByRole("link", { name: "Play “Wand”" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New playlist" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change “Wand”" })).toBeNull();
  });
});

describe("library panels", () => {
  function withLibrary(server: ReturnType<typeof setup>["server"]) {
    server.areas.dashboardFeatures.libraryPanels.push({
      id: "lib-1",
      folderId: null,
      name: "Revenue per day",
      model: {
        schemaVersion: 2,
        type: "table",
        title: "Revenue",
        targets: [
          { refId: "A", datasourceId: PG_ID, query: { sql: "SELECT amount FROM revenue" } },
        ],
        // Content a slot must not copy: the slot shape below would show it.
        options: { unit: "EUR" },
        fieldConfig: { decimals: 2 },
        transformations: [{ type: "filter" }],
        links: [{ title: "More", url: "/dashboards" }],
      },
      version: 1,
    });
  }

  it("searches the library once typing pauses, not for every letter", async () => {
    const { server } = setup("editor", emptyModel("Main"));
    withLibrary(server);
    const { user } = renderApp("/dashboards/library");
    expect(await screen.findByRole("heading", { level: 2, name: "Revenue per day" })).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search library panels" }), "Rev");
    await waitFor(() =>
      expect(
        server.calls.some((c) => c.path.includes("/library-panels?") && c.path.includes("q=Rev")),
      ).toBe(true),
    );
    const searches = server.calls.filter(
      (c) => c.path.includes("/library-panels?") && c.path.includes("q="),
    );
    expect(searches.map((c) => new URL(c.path, "http://x").searchParams.get("q"))).toEqual(["Rev"]);
  });

  it("adds a library panel; the dashboard stores only the reference and draws its content", async () => {
    const { server, stored } = setup("editor", emptyModel("Main"));
    withLibrary(server);
    const { user } = renderApp("/dashboards/d-main");
    await user.click((await screen.findAllByRole("button", { name: "Edit" }))[0] as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.click(screen.getByRole("button", { name: /^Library panel/ }));
    const dialog = screen.getByRole("dialog", { name: "Add library panel" });
    await user.click(await within(dialog).findByRole("radio", { name: /Revenue per day/ }));
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    const card = await screen.findByRole("article", { name: "Revenue" });
    expect(within(card).getByText("Library")).toBeTruthy();
    await saveDashboard(user);
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    const saved = latest(stored).model.panels[0];
    expect(saved).toEqual({
      id: expect.any(String),
      type: "table",
      title: "Revenue",
      grid: { x: 0, y: 0, w: 12, h: 8 },
      targets: [],
      transformations: [],
      options: {},
      fieldConfig: {},
      libraryPanelId: "lib-1",
    });
    // Viewing runs the library panel's queries through the panel route.
    await waitFor(() =>
      expect(server.areas.dashboards.panelQueries.some((q) => q.panelId === saved?.id)).toBe(true),
    );
  });

  it("warns how many dashboards change before a library panel is saved", async () => {
    const { server, stored } = setup("editor", {
      ...emptyModel("Main"),
      panels: [{ ...panel("lp", "Revenue"), targets: [], libraryPanelId: "lib-1" }],
    });
    withLibrary(server);
    addDashboard(server.areas.dashboards, "d-two", {
      ...emptyModel("Two"),
      panels: [{ ...panel("lp", "Revenue"), targets: [], libraryPanelId: "lib-1" }],
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Edit “Revenue”");
    const editor = await screen.findByRole("region", { name: "Edit panel" });
    expect(
      within(editor).getByText(/This panel shows the library panel “Revenue per day”/),
    ).toBeTruthy();
    await replace(
      user,
      within(editor).getByRole("textbox", { name: "Panel title" }),
      "Revenue net",
    );
    await user.click(within(editor).getByRole("button", { name: "Back to dashboard" }));
    const warning = await screen.findByRole("dialog", { name: "Change library panel?" });
    expect(
      await within(warning).findByText(
        "“Revenue per day” is shown by 2 dashboards. The change shows on all of them at once.",
      ),
    ).toBeTruthy();
    await user.click(within(warning).getByRole("button", { name: "Change everywhere" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.libraryPanels[0]?.version).toBe(2));
    expect(server.areas.dashboardFeatures.libraryPanels[0]?.model).toMatchObject({
      title: "Revenue net",
    });
    expect(await screen.findByRole("article", { name: "Revenue net" })).toBeTruthy();
    // The dashboard itself only keeps the reference.
    expect(stored.versions).toHaveLength(1);
  });

  it("makes a library panel from a panel", async () => {
    const { server, stored } = setup("editor", {
      ...emptyModel("Main"),
      panels: [
        panel("p1", "Orders", {
          options: { unit: "EUR" },
          fieldConfig: { decimals: 2 },
          transformations: [{ type: "filter" }],
          links: [{ title: "More", url: "/dashboards" }],
        }),
      ],
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Edit “Orders”");
    await user.click(
      within(await screen.findByRole("region", { name: "Edit panel" })).getByRole("button", {
        name: "Make library panel…",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Make library panel" });
    await user.click(within(dialog).getByRole("button", { name: "Make library panel" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.libraryPanels).toHaveLength(1));
    expect(server.areas.dashboardFeatures.libraryPanels[0]?.model).not.toHaveProperty("grid");
    await saveDashboard(user);
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    expect(latest(stored).model.panels[0]).toEqual({
      id: "p1",
      type: "table",
      title: "Orders",
      grid: { x: 0, y: 0, w: 12, h: 8 },
      targets: [],
      transformations: [],
      options: {},
      fieldConfig: {},
      libraryPanelId: "lib-1",
    });
  });

  it("shows why the server refuses a library panel's options and keeps the panel as it was", async () => {
    // Stored before a rule the server now runs on every library panel write.
    const { server, stored } = setup("editor", {
      ...emptyModel("Main"),
      panels: [panel("p1", "Orders", { fieldConfig: { defaults: { decimals: 99 } } })],
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Edit “Orders”");
    await user.click(
      within(await screen.findByRole("region", { name: "Edit panel" })).getByRole("button", {
        name: "Make library panel…",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Make library panel" });
    await user.click(within(dialog).getByRole("button", { name: "Make library panel" }));
    expect(
      await within(dialog).findByText(
        "Panel “Orders” has an option the server does not accept: model.fieldConfig.defaults.decimals must be at most 10",
      ),
    ).toBeTruthy();
    expect(server.areas.dashboardFeatures.libraryPanels).toHaveLength(0);
    expect(stored.versions).toHaveLength(1);
  });

  it("saves a library panel whose stored options predate a rule while they stay unchanged", async () => {
    const { server } = setup("editor", {
      ...emptyModel("Main"),
      panels: [{ ...panel("lp", "Revenue"), targets: [], libraryPanelId: "lib-1" }],
    });
    withLibrary(server);
    const lib = server.areas.dashboardFeatures.libraryPanels[0];
    if (lib !== undefined) {
      lib.model.options = {};
      lib.model.fieldConfig = { defaults: { decimals: 99 } };
    }
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Edit “Revenue”");
    const editor = await screen.findByRole("region", { name: "Edit panel" });
    await replace(
      user,
      within(editor).getByRole("textbox", { name: "Panel title" }),
      "Revenue net",
    );
    await user.click(within(editor).getByRole("button", { name: "Back to dashboard" }));
    const warning = await screen.findByRole("dialog", { name: "Change library panel?" });
    await user.click(within(warning).getByRole("button", { name: "Change everywhere" }));
    await waitFor(() => expect(server.areas.dashboardFeatures.libraryPanels[0]?.version).toBe(2));
  });
});

describe("JSON, import and export", () => {
  it("asks before closing the JSON model with typed changes", async () => {
    setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await openJson(user);
    const dialog = screen.getByRole("dialog", { name: "JSON model" });
    // Unchanged, Escape just closes it.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "JSON model" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "JSON model…" }));
    const again = screen.getByRole("dialog", { name: "JSON model" });
    await user.type(within(again).getByRole("textbox", { name: "Dashboard model" }), " ");
    await user.keyboard("{Escape}");
    const confirm = screen.getByRole("dialog", { name: "Discard JSON changes?" });
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "JSON model" })).toBeTruthy();
    await user.click(within(again).getByRole("button", { name: "Cancel" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Discard JSON changes?" })).getByRole("button", {
        name: "Discard",
      }),
    );
    expect(screen.queryByRole("dialog", { name: "JSON model" })).toBeNull();
    expect(dialog.isConnected).toBe(false);
  });

  it("applies an edited JSON model after the server checked it", async () => {
    const { stored } = setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await openJson(user);
    const dialog = screen.getByRole("dialog", { name: "JSON model" });
    const text = within(dialog).getByRole("textbox", { name: "Dashboard model" });
    await replace(user, text, "{ not json");
    await user.click(within(dialog).getByRole("button", { name: "Check and apply" }));
    expect(await within(dialog).findByText(/This is not valid JSON/)).toBeTruthy();
    const next = { ...latest(stored).model, title: "Main renamed" };
    await replace(user, text, JSON.stringify({ ...next, bogus: 1 }));
    await user.click(within(dialog).getByRole("button", { name: "Check and apply" }));
    expect(await within(dialog).findByText(/model.bogus: unknown field/)).toBeTruthy();
    await replace(user, text, JSON.stringify(next));
    await user.click(within(dialog).getByRole("button", { name: "Check and apply" }));
    await user.click(await screen.findByRole("button", { name: "Back to the dashboard" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Main renamed" })).toBeTruthy();
    await saveDashboard(user);
    await waitFor(() => expect(latest(stored).model.title).toBe("Main renamed"));
  });

  it("imports an export, mapping its data sources by kind and name after confirmation", async () => {
    const { server } = setup("editor", emptyModel("Main"));
    const exported = {
      kalzit: "dashboard",
      exportVersion: 1,
      model: {
        ...emptyModel("Imported"),
        panels: [
          {
            ...panel("p1", "Orders"),
            targets: [{ refId: "A", datasourceId: "elsewhere-1", query: { sql: "SELECT 1" } }],
          },
        ],
      },
      datasources: [{ id: "elsewhere-1", kind: "postgres", name: "Shop" }],
    };
    const shop = server.areas.datasources.datasources.find((d) => d.id === PG_ID);
    expect(shop).toBeDefined();
    const { user, location } = renderApp("/dashboards");
    await user.click(await screen.findByRole("button", { name: "Import" }));
    await user.click(await screen.findByRole("menuitem", { name: "Import…" }));
    const dialog = screen.getByRole("dialog", { name: "Import dashboard" });
    await fill(
      user,
      within(dialog).getByRole("textbox", { name: "Or paste the JSON" }),
      JSON.stringify({
        ...exported,
        datasources: [{ ...exported.datasources[0], name: shop?.name, kind: shop?.kind }],
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Check" }));
    const mapping = await within(dialog).findByRole("combobox", {
      name: new RegExp(shop?.name ?? ""),
    });
    expect((mapping as HTMLSelectElement).value).toBe(PG_ID);
    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    await waitFor(() => expect(location().pathname).toMatch(/^\/dashboards\/dash-new-/));
    const created = server.areas.dashboards.dashboards.at(-1) as StoredDashboard;
    expect(latest(created).model.panels[0]?.targets[0]?.datasourceId).toBe(PG_ID);
  });

  it("exports the dashboard with its data sources' kind and name", async () => {
    const created: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return "blob:export";
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "More ways to share" }));
    await user.click(screen.getByRole("menuitem", { name: "Export as JSON" }));
    await waitFor(() => expect(created).toHaveLength(1));
    const file = JSON.parse(await (created[0] as Blob).text());
    expect(file).toMatchObject({ kalzit: "dashboard", model: { title: "Main" } });
    expect(file.datasources[0]).toMatchObject({ id: PG_ID, kind: "postgres" });
  });
});

describe("copy and save as", () => {
  it("copies a panel into another dashboard as a new version there", async () => {
    const { server } = setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const other = addDashboard(server.areas.dashboards, "d-other", {
      ...emptyModel("Other"),
      panels: [panel("x", "Old")],
    });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await panelAction(user, "Copy to another dashboard: “Orders”");
    const dialog = screen.getByRole("dialog", { name: "Copy panel to another dashboard" });
    expect(within(dialog).queryByRole("radio", { name: "Main" })).toBeNull();
    await user.click(await within(dialog).findByRole("radio", { name: "Other" }));
    await user.click(within(dialog).getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("The panel was copied to “Other”.")).toBeTruthy();
    const panels = latest(other).model.panels;
    expect(panels.map((p) => p.title)).toEqual(["Old", "Orders"]);
    expect(panels[1]?.id).not.toBe("p1");
    expect(panels[1]?.grid.y).toBe(8);
  });

  it("saves the dashboard as a new one and opens it", async () => {
    const { server } = setup("editor", { ...emptyModel("Main"), panels: [panel("p1", "Orders")] });
    const { user, location } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Save as…" }));
    const dialog = screen.getByRole("dialog", { name: "Save as new dashboard" });
    expect(within(dialog).getByRole("textbox", { name: "Title" })).toHaveProperty(
      "value",
      "Main (copy)",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save as new dashboard" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/dash-new-1"));
    const created = server.areas.dashboards.dashboards.at(-1) as StoredDashboard;
    expect(created.folderId).toBe("f-ops");
    expect(latest(created).model.panels).toHaveLength(1);
  });
});
