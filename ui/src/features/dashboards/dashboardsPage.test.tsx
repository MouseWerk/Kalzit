import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_PERMISSIONS, installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { optionLabels, pickOption, waitForOption } from "../../test/select";
import { fakeProvisioned } from "../provisioning/test/fakeProvisioning";
import { emptyModel } from "./model";
import { addDashboard, addFolder, latest } from "./test/fakeDashboards";

/*
 * The dashboards page as the approved design draws it: one Import menu beside "New dashboard",
 * views with counts above the folder tree, a toolbar with search, tags, order and list or
 * tiles, and the dashboards opened last above "All dashboards".
 */

function setup(role = "editor", rolePermissions?: Record<string, string[]>) {
  const server = installFakeServer({
    signedIn: true,
    ...(rolePermissions === undefined ? {} : { rolePermissions }),
    user: { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] },
  });
  const { dashboards } = server.areas;
  addFolder(dashboards, "f-sales", "Sales");
  addFolder(dashboards, "f-dach", "DACH", { parentId: "f-sales" });
  addFolder(dashboards, "f-ops", "Operations");
  const dated = (
    id: string,
    title: string,
    folderId: string | null,
    day: number,
    tags?: string[],
  ) => {
    const stored = addDashboard(
      dashboards,
      id,
      { ...emptyModel(title), ...(tags === undefined ? {} : { tags }) },
      { folderId },
    );
    latest(stored).createdAt = Date.UTC(2026, 9, day);
    return stored;
  };
  dated("d-revenue", "Revenue by region", "f-dach", 5, ["kpi", "month"]);
  dated("d-orders", "Orders live", "f-sales", 3, ["live"]);
  dated("d-load", "Server load", "f-ops", 9, ["kpi"]);
  dated("d-top", "Overview", null, 1);
  return server;
}

/** The dashboard links of the list, in order. */
function listedTitles(): string[] {
  const table = screen.getByRole("table");
  return within(table)
    .getAllByRole("link")
    .map((link) => link.textContent ?? "");
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("the dashboards page", () => {
  it("counts all, favorites and every folder with its subfolders", async () => {
    const server = setup();
    server.areas.shell.stars.push({ dashboardId: "d-load", at: 1 });
    renderApp("/dashboards");
    const views = await screen.findByRole("navigation", { name: "Show dashboards" });
    expect(await within(views).findByRole("link", { name: "All dashboards 4" })).toBeTruthy();
    expect(within(views).getByRole("link", { name: "Favorites 1" })).toBeTruthy();
    expect(within(views).getByRole("link", { name: "Recently opened" })).toBeTruthy();
    expect(
      within(views).getByRole("link", { name: "All dashboards 4" }).getAttribute("aria-current"),
    ).toBe("page");
    const tree = screen.getByRole("navigation", { name: "Folders" });
    // Sales holds one dashboard itself and one in DACH below it.
    expect(await within(tree).findByRole("treeitem", { name: "Sales 2" })).toBeTruthy();
    expect(within(tree).getByRole("treeitem", { name: "DACH 1" })).toBeTruthy();
    expect(within(tree).getByRole("treeitem", { name: "Operations 1" })).toBeTruthy();
    // Playlists, library panels and the trash sit below, as links.
    const more = screen.getByRole("navigation", { name: "More for dashboards" });
    expect(
      within(more)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Playlists", "Library panels", "Trash"]);
  });

  it("shows the favorites and stars a dashboard from its row", async () => {
    const server = setup();
    server.areas.shell.stars.push({ dashboardId: "d-load", at: 1 });
    const { user, location } = renderApp("/dashboards");
    await screen.findByRole("link", { name: "Orders live" });
    const star = screen.getByRole("button", { name: "Favorite “Orders live”" });
    expect(star.getAttribute("aria-pressed")).toBe("false");
    const reads = () =>
      server.calls.filter((c) => c.method === "GET" && /\/dashboards(\?|\/counts)/.test(c.path))
        .length;
    const before = reads();
    await user.click(star);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Favorite “Orders live”" }).getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(server.areas.shell.stars.map((s) => s.dashboardId)).toContain("d-orders");
    // The row and the Favorites count change in place: the list and the counts are not read again.
    expect(await screen.findByRole("link", { name: "Favorites 2" })).toBeTruthy();
    expect(reads()).toBe(before);

    await user.click(await screen.findByRole("link", { name: "Favorites 2" }));
    await waitFor(() => expect(location().search).toEqual({ view: "starred" }));
    await waitFor(() => expect(listedTitles()).toEqual(["Server load", "Orders live"]));
    expect(screen.getByRole("heading", { level: 2, name: "Favorites" })).toBeTruthy();
  });

  it("holds both imports in one Import menu next to New dashboard", async () => {
    setup();
    const { user, location } = renderApp("/dashboards?folder=f-ops");
    const importMenu = await screen.findByRole("button", { name: "Import" });
    expect(screen.getByRole("button", { name: "New dashboard" })).toBeTruthy();
    // The old separate buttons are gone.
    expect(screen.queryByRole("link", { name: "Import from Grafana" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import…" })).toBeNull();

    await user.click(importMenu);
    const menu = await screen.findByRole("menu", { name: "Import" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Import from Grafana", "Import…"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Import…" }));
    expect(await screen.findByRole("dialog", { name: "Import dashboard" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Import" }));
    await user.click(await screen.findByRole("menuitem", { name: "Import from Grafana" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/import/grafana"));
    expect(location().search).toEqual({ folder: "f-ops" });
  });

  it("offers no import or new dashboard without the right to create one", async () => {
    setup("viewer");
    renderApp("/dashboards");
    await screen.findByRole("link", { name: "Orders live" });
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
  });

  it("sorts by last change, by name and by last opened", async () => {
    const server = setup();
    const { user, location } = renderApp("/dashboards");
    await screen.findByRole("link", { name: "Orders live" });
    // Newest change first by default.
    expect(listedTitles()).toEqual(["Server load", "Revenue by region", "Orders live", "Overview"]);
    expect(server.calls.some((c) => c.path.includes("sort=updated"))).toBe(true);

    const sort = screen.getByRole("combobox", { name: "Sort" });
    expect(sort.textContent).toContain("Last changed");
    expect(optionLabels(sort)).toEqual(["Last changed", "Name", "Last opened"]);
    await pickOption(user, sort, "Name");
    await waitFor(() => expect(location().search).toEqual({ sort: "title" }));
    await waitFor(() =>
      expect(listedTitles()).toEqual([
        "Orders live",
        "Overview",
        "Revenue by region",
        "Server load",
      ]),
    );

    server.areas.shell.views.push(
      { dashboardId: "d-top", at: 2 },
      { dashboardId: "d-orders", at: 1 },
    );
    await pickOption(user, screen.getByRole("combobox", { name: "Sort" }), "Last opened");
    await waitFor(() =>
      expect(listedTitles()).toEqual([
        "Overview",
        "Orders live",
        "Server load",
        "Revenue by region",
      ]),
    );
  });

  it("filters by tag and searches folder names and tags too", async () => {
    setup();
    const { user, location } = renderApp("/dashboards");
    await screen.findByRole("link", { name: "Orders live" });
    const tag = screen.getByRole("combobox", { name: "Tag" });
    await waitForOption(tag, "month");
    expect(optionLabels(tag)).toEqual(["All tags", "kpi", "live", "month"]);
    await pickOption(user, tag, "kpi");
    await waitFor(() => expect(location().search).toEqual({ tag: "kpi" }));
    await waitFor(() => expect(listedTitles()).toEqual(["Server load", "Revenue by region"]));
    expect(screen.getByRole("combobox", { name: "Tag" }).textContent).toContain("kpi");

    // A search that, with the tag, finds nothing says so and clears both.
    await user.type(screen.getByRole("searchbox", { name: "Search dashboards" }), "orders");
    expect(await screen.findByRole("heading", { name: "No matching dashboards" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(location().search).toEqual({}));

    await user.type(screen.getByRole("searchbox", { name: "Search dashboards" }), "dach");
    await waitFor(() => expect(listedTitles()).toEqual(["Revenue by region"]));
  });

  it("shows cards with a layout sketch and remembers the choice per person", async () => {
    const server = setup();
    const stored = server.areas.dashboards.dashboards.find((d) => d.id === "d-load");
    if (stored === undefined) throw new Error("no dashboard");
    latest(stored).model.panels = [
      {
        id: "p1",
        type: "timeseries",
        title: "CPU",
        grid: { x: 0, y: 0, w: 12, h: 8 },
        targets: [],
        transformations: [],
        options: {},
        fieldConfig: {},
      },
    ];
    const { user } = renderApp("/dashboards");
    await screen.findByRole("link", { name: "Orders live" });
    const display = screen.getByRole("group", { name: "Display" });
    expect(within(display).getByRole("button", { name: "List" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await user.click(within(display).getByRole("button", { name: "Cards" }));
    expect(
      within(display).getByRole("button", { name: "Cards" }).getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => expect(document.querySelectorAll(".dashboard-tile")).toHaveLength(4));
    const tiles = document.querySelector(".dashboard-tiles") as HTMLElement;
    expect(within(tiles).getByRole("link", { name: "Server load" })).toBeTruthy();
    expect(server.calls.some((c) => c.path.includes("layout=true"))).toBe(true);
    // The sketch draws the panel where it sits, without anything it shows.
    const tile = within(tiles).getByRole("link", { name: "Server load" }).closest("li");
    expect(tile?.querySelectorAll("svg rect").length).toBeGreaterThan(0);
    expect(tile?.textContent).not.toContain("CPU");
    expect(window.localStorage.getItem(`kalzit.dashboardsDisplay.${TEST_USER.id}`)).toBe("tiles");

    cleanup();
    renderApp("/dashboards");
    const again = await screen.findByRole("group", { name: "Display" });
    expect(within(again).getByRole("button", { name: "Cards" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("lists what was opened last under its own entry, not twice on All dashboards", async () => {
    const server = setup();
    server.areas.shell.views.push(
      { dashboardId: "d-top", at: 2 },
      { dashboardId: "d-orders", at: 1 },
    );
    const { user, location } = renderApp("/dashboards");
    await screen.findByRole("link", { name: "Orders live" });
    expect(screen.queryByRole("region", { name: "Recently opened" })).toBeNull();

    const views = screen.getByRole("navigation", { name: "Show dashboards" });
    await user.click(within(views).getByRole("link", { name: "Recently opened" }));
    await waitFor(() => expect(location().search).toEqual({ view: "recent" }));
    expect(screen.getByRole("combobox", { name: "Sort" }).textContent).toContain("Last opened");
  });

  it("explains an empty favorites view", async () => {
    setup();
    renderApp("/dashboards?view=starred");
    expect(await screen.findByRole("heading", { name: "No favorites yet" })).toBeTruthy();
  });

  it("gives every row a menu, on its … and on a right click, for the row under the pointer", async () => {
    const server = setup();
    const { user, location } = renderApp("/dashboards");
    const link = await screen.findByRole("link", { name: "Orders live" });
    // A right click on the row (the link covers it) opens the row's menu, not the browser's.
    expect(fireEvent.contextMenu(link, { clientX: 20, clientY: 20 })).toBe(false);
    const menu = await screen.findByRole("menu", { name: /^Orders live, Dashboard · / });
    expect(
      Array.from(menu.querySelectorAll('[role^="menuitem"]'), (item) => item.textContent),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Open"),
        expect.stringContaining("Open in a new tab"),
        expect.stringContaining("Copy link"),
        expect.stringContaining("Favorite"),
        expect.stringContaining("Edit"),
        expect.stringContaining("Move…"),
        expect.stringContaining("Save as…"),
        expect.stringContaining("Move to trash"),
      ]),
    );
    // Open names its key, as Enter on the row does the same.
    const open = within(menu).getByRole("menuitem", { name: /^Open(?! in)/ });
    expect(open.getAttribute("aria-keyshortcuts")).toBe("Enter");
    expect(open.querySelector(".toolbar-menu__key")?.textContent).toContain("Enter");
    await user.click(within(menu).getByRole("menuitem", { name: /Move to trash/ }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Orders live" })).toBeNull());
    expect(await screen.findByText("“Orders live” moved to the trash")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("link", { name: "Orders live" })).toBeTruthy();

    // The "…" holds the same; Move… takes the dashboard to another folder.
    await user.click(screen.getByRole("button", { name: "Actions for Server load" }));
    await user.click(await screen.findByRole("menuitem", { name: /Move…/ }));
    const dialog = await screen.findByRole("dialog", { name: "Move “Server load”" });
    await pickOption(user, within(dialog).getByRole("combobox", { name: "Folder" }), "Sales");
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const moved = server.areas.dashboards.dashboards.find((d) => d.id === "d-load");
    expect(moved?.folderId).toBe("f-sales");

    // Shift+F10 on a row's link opens its menu at the row; Edit opens the dashboard in edit mode.
    screen.getByRole("link", { name: "Overview" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    const keyMenu = await screen.findByRole("menu", { name: /^Overview, / });
    expect(keyMenu.getAttribute("data-via")).toBe("keyboard");
    await user.click(within(keyMenu).getByRole("menuitem", { name: /^Edit/ }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-top"));
    expect(await screen.findByRole("button", { name: "Finish editing" })).toBeTruthy();
  });

  it("greys Edit and Move with the reason while a save is refused (frame 9, D10)", async () => {
    const server = setup("editor", {
      editor: [...(BUILT_IN_ROLE_PERMISSIONS.editor ?? []), "provisioning:read"],
    });
    server.areas.provisioning.resources.push(fakeProvisioned({ resourceId: "d-load" }));
    server.areas.dashboards.publicLinksBlockSave.push("d-orders");
    const { user } = renderApp("/dashboards");
    const item = (menu: HTMLElement, name: RegExp) => within(menu).getByRole("menuitem", { name });
    for (const [title, reason] of [
      ["Server load", "managed in files"],
      ["Orders live", "shared publicly"],
    ] as const) {
      const link = await screen.findByRole("link", { name: title });
      fireEvent.contextMenu(link, { clientX: 20, clientY: 20 });
      const menu = await screen.findByRole("menu", { name: new RegExp(`^${title}, `) });
      for (const name of [/^Edit/, /^Move…/]) {
        expect(item(menu, name).getAttribute("aria-disabled")).toBe("true");
        expect(item(menu, name).textContent).toContain(reason);
      }
      // Save as… stays: a copy is not the dashboard.
      expect(item(menu, /^Save as…/).getAttribute("aria-disabled")).not.toBe("true");
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
    // A dashboard neither managed nor held back keeps them.
    fireEvent.contextMenu(screen.getByRole("link", { name: "Overview" }));
    const free = await screen.findByRole("menu", { name: /^Overview, / });
    expect(item(free, /^Edit/).getAttribute("aria-disabled")).not.toBe("true");
  });

  it("moves only into folders the person may write in", async () => {
    // No folder right of the role; a grant opens Sales alone.
    const server = setup("editor", {
      editor: (BUILT_IN_ROLE_PERMISSIONS.editor ?? []).filter((p) => p !== "folders:write"),
    });
    server.areas.dashboards.grants["f-sales"] = { write: true };
    const { user } = renderApp("/dashboards");
    await user.click(await screen.findByRole("button", { name: "Actions for Server load" }));
    await user.click(await screen.findByRole("menuitem", { name: /Move…/ }));
    const dialog = await screen.findByRole("dialog", { name: "Move “Server load”" });
    // Where it is now stays listed, so the choice shows it.
    expect(optionLabels(within(dialog).getByRole("combobox", { name: "Folder" }))).toEqual([
      "No folder",
      "Operations",
      "Sales",
    ]);
  });

  it("offers the top level only with the organization-wide right to write", async () => {
    // Writing comes from grants alone: on the dashboard and on Sales.
    const server = setup("editor", {
      editor: (BUILT_IN_ROLE_PERMISSIONS.editor ?? []).filter(
        (p) => p !== "folders:write" && p !== "dashboards:write",
      ),
    });
    server.areas.dashboards.grants["d-load"] = { write: true };
    server.areas.dashboards.grants["f-sales"] = { write: true };
    const { user } = renderApp("/dashboards");
    await user.click(await screen.findByRole("button", { name: "Actions for Server load" }));
    await user.click(await screen.findByRole("menuitem", { name: /Move…/ }));
    const dialog = await screen.findByRole("dialog", { name: "Move “Server load”" });
    expect(optionLabels(within(dialog).getByRole("combobox", { name: "Folder" }))).toEqual([
      "Operations",
      "Sales",
    ]);
  });

  it("offers a viewer only what reading allows in a row's menu", async () => {
    setup("viewer");
    renderApp("/dashboards");
    const link = await screen.findByRole("link", { name: "Orders live" });
    fireEvent.contextMenu(link);
    const menu = await screen.findByRole("menu", { name: /^Orders live, / });
    const labels = Array.from(
      menu.querySelectorAll('[role^="menuitem"]'),
      (item) => item.textContent ?? "",
    );
    expect(labels.some((label) => label.includes("Copy link"))).toBe(true);
    expect(labels.some((label) => /Edit|Move|trash/.test(label))).toBe(false);
  });
});
