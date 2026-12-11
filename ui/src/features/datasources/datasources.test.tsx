import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_PERMISSIONS, installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { optionLabels, pickOption } from "../../test/select";
import { fakeAdmin } from "../admin/test/fakeAdmin";
import { profileView } from "../settings/test/fakeNetwork";
import { FAKE_KINDS, PG_ID, PROM_ID } from "./test/fakeDatasources";

/** The source page's header test; the form's footer offers the same action under the same name. */
function headerTest(): HTMLElement {
  return screen.getAllByRole("button", { name: "Test connection" })[0] as HTMLElement;
}

/** The form's own test: the last button of that name, the only one on the add page. */
function formTest(): HTMLElement {
  return screen.getAllByRole("button", { name: "Test connection" }).at(-1) as HTMLElement;
}

/** Fills a field at once: typing key by key is slow, and these tests check what is sent. */
async function fill(user: ReturnType<typeof renderApp>["user"], field: HTMLElement, text: string) {
  await user.click(field);
  await user.paste(text);
}

function asRole(role: string) {
  return { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] };
}

function open(path: string, role = "admin") {
  const server = installFakeServer({ signedIn: true, user: asRole(role) });
  return { server, ...renderApp(path) };
}

/** As `open`, for an admin who may read teams too, as the built-in roles on the server may. */
function openWithTeams(path: string) {
  const server = installFakeServer({
    signedIn: true,
    user: asRole("admin"),
    rolePermissions: { admin: [...(BUILT_IN_ROLE_PERMISSIONS.admin ?? []), "teams:read"] },
  });
  return { server, ...renderApp(path) };
}

type Server = ReturnType<typeof installFakeServer>;

const lastCall = (server: Server, method: string, part: string) =>
  server.calls.filter((call) => call.method === method && call.path.includes(part)).at(-1);

/** The requests that added a data source (not the tests of unsaved settings). */
const adds = (server: Server) =>
  server.calls.filter((call) => call.method === "POST" && call.path.endsWith("/datasources"));

/** Opens a closed section of the form by its title (its name also holds the summary). */
async function openSection(user: ReturnType<typeof open>["user"], title: string) {
  await user.click(screen.getByRole("button", { name: new RegExp(`^${title}`) }));
}

/** Runs "Test connection" from a row's menu, as on the board. */
async function testFromMenu(user: ReturnType<typeof open>["user"], name: string) {
  await user.click(screen.getByRole("button", { name: `Actions for “${name}”` }));
  await user.click(await screen.findByRole("menuitem", { name: "Test connection" }));
}

async function pickKind(user: ReturnType<typeof open>["user"], name: string) {
  await user.click(await screen.findByRole("link", { name }));
  await screen.findByRole("textbox", { name: "Name" });
}

describe("data source list", () => {
  it("lists data sources with their kind and offers to add one to admins", async () => {
    open("/data-sources");
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("link", { name: "Sales DB" })).toBeTruthy();
    expect(within(table).getByText("PostgreSQL")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add data source" })).toBeTruthy();
  });

  it("marks a source whose certificate is not verified, calmly, in the list", async () => {
    const { server } = open("/data-sources");
    server.areas.datasources.datasources.push({
      id: "ds-intranet",
      name: "Intranet metrics",
      kind: "prometheus",
      settings: { url: "https://metrics.intranet", tlsSkipVerify: true },
      secrets: {},
      createdAt: Date.UTC(2026, 5, 1),
      updatedAt: Date.UTC(2026, 5, 1),
    });
    const table = await screen.findByRole("table");
    const row = within(table).getByRole("link", { name: "Intranet metrics" }).closest("tr");
    expect(within(row as HTMLElement).getByText("Certificate not verified")).toBeTruthy();
    expect(within(table).getAllByText("Certificate not verified")).toHaveLength(1);
  });

  it("pages through a long list with the cursor", async () => {
    const { server, user } = open("/data-sources");
    for (let i = 0; i < 60; i++) {
      server.areas.datasources.datasources.push({
        id: `ds-${i}`,
        name: `Source ${String(i).padStart(2, "0")}`,
        kind: "sqlite",
        settings: { path: `/data/${i}.db` },
        secrets: {},
        createdAt: Date.UTC(2026, 5, 1) + i,
        updatedAt: Date.UTC(2026, 5, 1) + i,
      });
    }
    const table = await screen.findByRole("table");
    // The first page has the server's default of 50 rows plus the header.
    expect(within(table).getAllByRole("row")).toHaveLength(51);
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(63));
    expect(lastCall(server, "GET", "/datasources?")?.path).toContain("cursor=50");
  });

  it("lets editors read the list and test a connection, but not change sources", async () => {
    const { server, user } = open("/data-sources", "editor");
    const table = await screen.findByRole("table");
    expect(within(table).queryByRole("link", { name: "Sales DB" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Add data source" })).toBeNull();
    server.areas.datasources.health[PG_ID] = {
      ok: false,
      message: "password authentication failed",
      latencyMs: 40,
      code: "datasource_error",
    };
    await testFromMenu(user, "Sales DB");
    const row = within(table).getByRole("row", { name: /Sales DB/ });
    expect(await within(row).findByText("Unreachable")).toBeTruthy();
    // The side panel tells why.
    await user.click(within(row).getByRole("button", { name: "Details of “Sales DB”" }));
    const panel = await screen.findByRole("complementary", { name: "Sales DB" });
    expect(within(panel).getByText("The connection failed")).toBeTruthy();
    expect(within(panel).getByText(/The data source reported an error/)).toBeTruthy();
    expect(within(panel).getByText("password authentication failed")).toBeTruthy();
    // Editors query but do not change the source: no edit link, no access tab.
    expect(within(panel).queryByRole("link", { name: "Edit" })).toBeNull();
    expect(within(panel).queryByRole("tab", { name: "Access" })).toBeNull();
    // They see where it is used, but who changed it stays with who may change it.
    expect(within(panel).getByRole("tab", { name: "Usage" })).toBeTruthy();
    expect(within(panel).queryByRole("tab", { name: "History" })).toBeNull();
  });

  it("shows status tiles and filters the list by search, kind and status", async () => {
    const { server, user } = open("/data-sources");
    server.areas.datasources.health[PG_ID] = { ok: true, message: "", latencyMs: 12 };
    server.areas.datasources.health[PROM_ID] = { ok: true, message: "", latencyMs: 840 };
    const table = await screen.findByRole("table");
    const tiles = screen.getByRole("region", { name: "Status overview" });
    expect(within(tiles).getAllByText("Not tested yet")).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Test all" }));
    await waitFor(() =>
      expect(within(tiles).getByRole("button", { name: /Slow/ }).textContent).toContain(
        "Metrics · 840 ms",
      ),
    );
    expect(within(tiles).getByRole("button", { name: /Connected/ }).textContent).toContain(
      "Median",
    );
    expect(await screen.findByText("Tested 2 data sources.")).toBeTruthy();

    // A status tile filters by its status, and again shows everything.
    const source = (name: string) => screen.queryByRole("link", { name });
    await user.click(within(tiles).getByRole("button", { name: /Slow/ }));
    expect(source("Sales DB")).toBeNull();
    expect(source("Metrics")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(source("Sales DB")).toBeTruthy();

    // Kind groups and search.
    await user.click(screen.getByRole("radio", { name: /^Tables/ }));
    expect(source("Metrics")).toBeNull();
    await user.click(screen.getByRole("radio", { name: /^All/ }));
    await user.type(screen.getByRole("searchbox", { name: "Search name or kind" }), "prom");
    expect(source("Sales DB")).toBeNull();
    expect(within(table).getByRole("link", { name: "Metrics" })).toBeTruthy();
    expect(screen.getByText("1 of 2 sources")).toBeTruthy();
  });

  it("shows who has access in the side panel and opens the access dialog from it", async () => {
    const { server, user } = open("/data-sources");
    fakeAdmin(server).grants.push({
      id: "g-pg",
      subjectType: "team",
      subjectId: "t1",
      subjectName: "Analysts",
      resourceType: "datasource",
      resourceId: PG_ID,
      level: "query",
      createdAt: 0,
    });
    const table = await screen.findByRole("table");
    const row = within(table).getByRole("row", { name: /Sales DB/ });
    await user.click(within(row).getByRole("button", { name: "Details of “Sales DB”" }));
    const panel = await screen.findByRole("complementary", { name: "Sales DB" });
    expect(within(panel).getByRole("link", { name: "Edit" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Open in Explore" })).toBeTruthy();
    await user.click(within(panel).getByRole("tab", { name: "Access" }));
    const level = await within(panel).findByRole("combobox", { name: "Access for Analysts" });
    expect(level.textContent).toContain("Can query");
    expect(within(panel).getByRole("heading", { name: "Teams 1" })).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Manage access…" }));
    expect(await screen.findByRole("dialog", { name: "Access to “Sales DB”" })).toBeTruthy();
  });

  it("shows address, teams, usage and the last change from the server, testing nothing", async () => {
    const { server, user } = openWithTeams("/data-sources");
    const pg = server.areas.datasources.datasources.find((ds) => ds.id === PG_ID);
    if (pg === undefined) throw new Error("no fixture");
    Object.assign(pg, {
      lastTest: { ok: true, warnings: [], testedAt: Date.now() - 60_000, latencyMs: 12 },
      teams: [
        { id: "t1", name: "Vertrieb", level: "query" },
        { id: "t2", name: "Betrieb", level: "edit" },
      ],
      usedIn: 7,
      updatedBy: "Maria Kunz",
      latency: [
        { at: Date.now() - 7_200_000, ms: 10 },
        { at: Date.now() - 3_600_000, ms: 14 },
      ],
    });
    const table = await screen.findByRole("table");
    const row = within(table).getByRole("row", { name: /Sales DB/ });
    expect(within(row).getByText("db.internal")).toBeTruthy();
    expect(within(row).getByText("Vertrieb")).toBeTruthy();
    expect(within(row).getByText("+1 teams")).toBeTruthy();
    expect(within(row).getByText("Connected")).toBeTruthy();
    expect(within(row).getByText("12 ms")).toBeTruthy();
    expect(within(row).getByRole("img", { name: "Latency over the last 24 hours" })).toBeTruthy();
    expect(within(row).getByText("7 dashboards")).toBeTruthy();
    expect(within(row).getByText("by Maria Kunz")).toBeTruthy();
    // The stored test stands in: loading the list opened no connection.
    expect(server.calls.some((call) => call.path.endsWith("/health"))).toBe(false);
    // The team filter keeps the sources shared with that team.
    await pickOption(user, screen.getByRole("combobox", { name: "Team" }), "Betrieb");
    expect(screen.queryByRole("link", { name: "Metrics" })).toBeNull();
    expect(screen.getByRole("link", { name: "Sales DB" })).toBeTruthy();
  });

  it("moves selected sources to the trash at once and brings them back with Undo", async () => {
    const { server, user } = open("/data-sources");
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("checkbox", { name: "Select “Sales DB”" }));
    await user.click(within(table).getByRole("checkbox", { name: "Select “Metrics”" }));
    const bar = screen.getByRole("region", { name: "Selection" });
    expect(within(bar).getByText("2 selected of 2")).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Test" })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Share" })).toBeTruthy();
    await user.click(within(bar).getByRole("button", { name: "Move to trash" }));
    expect(await screen.findByText("2 data sources are in the trash.")).toBeTruthy();
    expect(server.areas.datasources.bulk.at(-1)).toEqual({
      action: "delete",
      ids: expect.arrayContaining([PG_ID, PROM_ID]),
    });
    expect(await screen.findByRole("heading", { name: "No data sources yet" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("link", { name: "Sales DB" })).toBeTruthy();
    expect(server.areas.datasources.bulk.at(-1)?.action).toBe("restore");
  });

  it("opens a row's menu on a right click for that row alone, with the selection left alone", async () => {
    const { server, user } = open("/data-sources");
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("checkbox", { name: "Select “Sales DB”" }));
    // Board ContextMenus086, D7: the menu is for the row under the pointer, not the selection.
    fireEvent.contextMenu(within(table).getByRole("link", { name: "Metrics" }));
    const menu = await screen.findByRole("menu", { name: "Metrics" });
    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]'), (item) =>
      (item.textContent ?? "").trim(),
    );
    await user.keyboard("{Escape}");
    await user.click(within(table).getByRole("button", { name: "Actions for “Metrics”" }));
    const more = await screen.findByRole("menu", { name: /Metrics/ });
    expect(
      Array.from(more.querySelectorAll('[role="menuitem"]'), (item) =>
        (item.textContent ?? "").trim(),
      ),
    ).toEqual(labels);
    await user.keyboard("{Escape}");
    fireEvent.contextMenu(within(table).getByRole("link", { name: "Metrics" }));
    await user.click(
      within(await screen.findByRole("menu", { name: "Metrics" })).getByRole("menuitem", {
        name: "Move to trash",
      }),
    );
    await waitFor(() =>
      expect(server.areas.datasources.bulk.at(-1)).toEqual({ action: "delete", ids: [PROM_ID] }),
    );
    expect(
      within(screen.getByRole("region", { name: "Selection" })).getByText(/^1 selected/),
    ).toBeTruthy();
  });

  it("shares selected sources with a team, a grant already there counting as shared", async () => {
    const { server, user } = openWithTeams("/data-sources");
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("checkbox", { name: "Select all shown sources" }));
    await user.click(screen.getByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: "Share selected sources (2)" });
    await within(dialog).findByRole("combobox", { name: "Team" });
    server.failNext("/api/orgs/o1/grants", 409, "conflict", "POST");
    await user.click(within(dialog).getByRole("button", { name: "Share" }));
    expect(await screen.findByText("Shared with Analysts: 2 sources")).toBeTruthy();
  });

  it("selects every shown source from the header and offers only what the caller may do", async () => {
    const { user } = open("/data-sources", "editor");
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("checkbox", { name: "Select all shown sources" }));
    const bar = screen.getByRole("region", { name: "Selection" });
    expect(within(bar).getByText("2 selected of 2")).toBeTruthy();
    // Editors test and export, but neither share nor trash.
    expect(within(bar).getByRole("button", { name: "Test" })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Export" })).toBeTruthy();
    expect(within(bar).queryByRole("button", { name: "Share" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Move to trash" })).toBeNull();
    await user.click(within(bar).getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("region", { name: "Selection" })).toBeNull();
  });

  it("changes a team's access in place and undoes it", async () => {
    const { server, user } = open("/data-sources");
    const admin = fakeAdmin(server);
    admin.grants.push({
      id: "g-pg",
      subjectType: "team",
      subjectId: "t1",
      subjectName: "Analysts",
      resourceType: "datasource",
      resourceId: PG_ID,
      level: "query",
      createdAt: 0,
    });
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button", { name: "Actions for “Sales DB”" }));
    await user.click(await screen.findByRole("menuitem", { name: "Share…" }));
    const panel = await screen.findByRole("complementary", { name: "Sales DB" });
    const level = await within(panel).findByRole("combobox", { name: "Access for Analysts" });
    await pickOption(user, level, "Can edit");
    expect(await screen.findByText("Analysts now has: Can edit")).toBeTruthy();
    const posted = () =>
      server.calls.filter((call) => call.method === "POST" && call.path.endsWith("/grants"));
    expect(posted().at(-1)?.body).toMatchObject({ subjectId: "t1", level: "edit" });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(posted().at(-1)?.body).toMatchObject({ level: "query" }));
  });

  it("shows where a source is used and what happened to it", async () => {
    const { server, user } = open("/data-sources");
    const pg = server.areas.datasources.datasources.find((ds) => ds.id === PG_ID);
    if (pg === undefined) throw new Error("no fixture");
    pg.dashboards = [{ id: "d1", title: "Umsatz", updatedAt: 0 }];
    pg.history = [
      { id: "a1", action: "datasource.updated", actorName: "Maria Kunz", at: Date.now() - 120_000 },
    ];
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button", { name: "Details of “Sales DB”" }));
    const panel = await screen.findByRole("complementary", { name: "Sales DB" });
    await user.click(within(panel).getByRole("tab", { name: "Usage" }));
    expect(await within(panel).findByRole("link", { name: "Umsatz" })).toBeTruthy();
    await user.click(within(panel).getByRole("tab", { name: "History" }));
    expect(await within(panel).findByText("Changed")).toBeTruthy();
    expect(within(panel).getByText(/Maria Kunz/)).toBeTruthy();
  });

  it("loads every page while searching a list that is not fully loaded", async () => {
    const { server, user } = open("/data-sources");
    for (let i = 0; i < 60; i++) {
      server.areas.datasources.datasources.push({
        id: `ds-${i}`,
        name: `Source ${String(i).padStart(2, "0")}`,
        kind: "sqlite",
        settings: { path: `/data/${i}.db` },
        secrets: {},
        createdAt: Date.UTC(2026, 5, 1) + i,
        updatedAt: Date.UTC(2026, 5, 1) + i,
      });
    }
    await screen.findByRole("table");
    // Only the first page is loaded: the total says there may be more.
    expect(screen.getByText("50 of 50+ sources")).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search name or kind" }), "Source 5");
    expect(await screen.findByRole("link", { name: "Source 59" })).toBeTruthy();
    expect(lastCall(server, "GET", "/datasources?")?.path).toContain("cursor=50");
    expect(screen.getByText("10 of 62 sources")).toBeTruthy();
  });

  it("shows a refused test as no access, not as an unreachable source", async () => {
    const { server, user } = open("/data-sources");
    const table = await screen.findByRole("table");
    server.failNext(`/api/orgs/o1/datasources/${PG_ID}/health`, 403, "forbidden", "POST");
    await testFromMenu(user, "Sales DB");
    const row = within(table).getByRole("row", { name: /Sales DB/ });
    expect(await within(row).findByText("No access")).toBeTruthy();
    // One live region for the page tells the outcome.
    expect(screen.getByText("Sales DB: No access")).toBeTruthy();
  });

  it("forgets a test result once the source is saved again", async () => {
    const { server, user } = open("/data-sources");
    server.areas.datasources.health[PG_ID] = { ok: true, message: "", latencyMs: 12 };
    const table = await screen.findByRole("table");
    await testFromMenu(user, "Sales DB");
    const row = () => within(screen.getByRole("table")).getByRole("row", { name: /Sales DB/ });
    expect(await within(row()).findByText("Connected")).toBeTruthy();
    await user.click(within(table).getByRole("link", { name: "Sales DB" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.type(name, " 2");
    // A changed setting: the server drops the kept test then (a rename alone keeps it).
    await openSection(user, "Limits");
    await user.type(await screen.findByRole("textbox", { name: "Row limit (optional)" }), "1000");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    await user.click(within(nav).getByRole("link", { name: "Data sources" }));
    await screen.findByRole("table");
    await waitFor(() =>
      expect(
        within(
          within(screen.getByRole("table")).getByRole("row", { name: /Sales DB 2/ }),
        ).getByText("Not tested"),
      ).toBeTruthy(),
    );
  });

  it("says so when the grants cannot be read", async () => {
    const { server, user } = open("/data-sources");
    fakeAdmin(server).managesResources = false;
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button", { name: "Details of “Sales DB”" }));
    const panel = await screen.findByRole("complementary", { name: "Sales DB" });
    // The panel takes focus on the next frame; a tab clicked before it would lose the focus again.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    await user.click(within(panel).getByRole("tab", { name: "Access" }));
    expect(
      await within(panel).findByText(
        "You cannot see who has access to this. Ask someone who manages its access.",
      ),
    ).toBeTruthy();
    // Home and End move between the tabs.
    await user.keyboard("{Home}");
    expect(within(panel).getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await user.keyboard("{End}");
    expect(within(panel).getByRole("tab", { name: "History" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("opens the side panel from a row click and moves focus to it", async () => {
    const { user } = open("/data-sources");
    const table = await screen.findByRole("table");
    const row = within(table).getByRole("row", { name: /Metrics/ });
    await user.click(within(row).getAllByRole("cell")[2] as HTMLElement);
    await screen.findByRole("complementary", { name: "Metrics" });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Metrics"));
    expect(row.getAttribute("aria-selected")).toBe("true");
  });

  it("closes the side panel with Escape and returns focus to the row", async () => {
    const { user } = open("/data-sources");
    const table = await screen.findByRole("table");
    const details = within(table).getByRole("button", { name: "Details of “Sales DB”" });
    await user.click(details);
    const panel = await screen.findByRole("complementary", { name: "Sales DB" });
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(panel.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(details));
  });

  it("names every kind of the server's registry in the empty list, not a fixed few", async () => {
    const { server } = open("/data-sources");
    server.areas.datasources.datasources.length = 0;
    expect(await screen.findByRole("heading", { name: "No data sources yet" })).toBeTruthy();
    const text = await screen.findByText(/Available kinds:/);
    for (const kind of FAKE_KINDS) {
      expect(text.textContent).toContain(kind.name);
    }
    expect(text.textContent).toContain("MongoDB");
    // The way forward is in the empty list itself, for those who may add a source.
    expect(
      screen.getByRole("link", { name: "Add the first data source" }).getAttribute("href"),
    ).toBe("/data-sources/new");
  });

  it("shows viewers without a grant an empty list and no Explore", async () => {
    open("/data-sources", "viewer");
    // The server lists only what the caller may read, so a viewer without a grant sees nothing.
    expect(await screen.findByRole("heading", { name: "No data sources yet" })).toBeTruthy();
    expect(screen.getByText(/the data sources your role or access given to you/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Add the first data source" })).toBeNull();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("link", { name: "Data sources" })).toBeTruthy();
    expect(within(nav).queryByRole("link", { name: "Explore" })).toBeNull();
  });

  it("lists a source granted to a viewer and nothing else", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PG_ID] = "query";
    renderApp("/data-sources");
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Sales DB")).toBeTruthy();
    expect(within(table).queryByText("Metrics")).toBeNull();
  });

  it("lets a viewer with an edit grant change and test that one source", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PG_ID] = "edit";
    const { user } = renderApp("/data-sources");
    const table = await screen.findByRole("table");
    // The source's own `access` decides, not the viewer role.
    expect(within(table).getByRole("link", { name: "Sales DB" })).toBeTruthy();
    await user.click(within(table).getByRole("button", { name: "Actions for “Sales DB”" }));
    expect(await screen.findByRole("menuitem", { name: "Test connection" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Move to trash" })).toBeTruthy();
    // A copy is a new source: that stays an org-wide right.
    expect(screen.queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("link", { name: "Trash" })).toBeTruthy();
    // Adding a source stays an org-wide right.
    expect(screen.queryByRole("link", { name: "Add data source" })).toBeNull();
  });

  it("shows Explore in the nav to a viewer with only a query grant, from cached data", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PG_ID] = "query";
    const { user } = renderApp("/");
    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    expect(await within(nav).findByRole("link", { name: "Explore" })).toBeTruthy();
    const lists = () =>
      server.calls.filter((c) => c.method === "GET" && /\/datasources(\?|$)/.test(c.path)).length;
    const before = lists();
    // Moving through the app renders the shell again; the list is not fetched again.
    await user.click(within(nav).getByRole("link", { name: "Dashboards" }));
    await user.click(within(nav).getByRole("link", { name: "Explore" }));
    await screen.findByRole("combobox", { name: "Data source" });
    expect(lists()).toBe(before);
  });

  it("opens Explore for a viewer with a query grant, with only that source", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PG_ID] = "query";
    renderApp("/explore");
    const picker = await screen.findByRole("combobox", { name: "Data source" });
    expect(optionLabels(picker)).toEqual(["Sales DB"]);
  });

  it("follows the org role when the server sends no access flags", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PG_ID] = "edit";
    server.areas.datasources.sendAccess = false;
    renderApp("/data-sources");
    const table = await screen.findByRole("table");
    expect(within(table).queryByRole("link", { name: "Sales DB" })).toBeNull();
    expect(within(table).getByText("Sales DB")).toBeTruthy();
  });
});

describe("adding a data source", () => {
  it("names each kind card by the product and describes it with its summary", async () => {
    open("/data-sources/new");
    const card = await screen.findByRole("link", { name: "PostgreSQL" });
    const description = document.getElementById(card.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toBe("Relational database, TimescaleDB included.");
    expect(card.querySelector(".kind-logo")?.getAttribute("data-logo")).toBe("postgresql");
  });

  it("starts from the kind's defaults and sends them, with secrets only in secrets", async () => {
    const { server, user, location } = open("/data-sources/new");
    await pickKind(user, "PostgreSQL");
    expect(screen.getByText(/pg_read_all_data/)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Port (optional)" })).toHaveProperty(
      "value",
      "5432",
    );
    await openSection(user, "TLS");
    expect(screen.getByRole("combobox", { name: "TLS mode" })).toHaveProperty("value", "auto");
    expect(screen.getByRole("textbox", { name: "CA certificate (PEM) (optional)" }).tagName).toBe(
      "TEXTAREA",
    );

    await user.click(screen.getByRole("button", { name: "Add data source" }));
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(name.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(lastCall(server, "POST", "/datasources")).toBeUndefined();

    await fill(user, name, "Warehouse");
    await fill(user, screen.getByRole("textbox", { name: "Host" }), "db.example.com");
    await fill(user, screen.getByRole("textbox", { name: "Database" }), "dwh");
    await fill(user, screen.getByRole("textbox", { name: "User name" }), "kalzit_reader");
    await fill(user, screen.getByLabelText("Password (optional)"), "pw");
    await user.click(screen.getByRole("button", { name: "Add data source" }));

    await screen.findByRole("heading", { level: 1, name: "Warehouse" });
    expect(location().pathname).toBe("/data-sources/ds-new-1");
    expect(lastCall(server, "POST", "/datasources")?.body).toEqual({
      name: "Warehouse",
      kind: "postgres",
      settings: {
        host: "db.example.com",
        port: 5432,
        database: "dwh",
        user: "kalzit_reader",
        sslMode: "auto",
        tlsSkipVerify: false,
      },
      secrets: { password: "pw" },
    });
    expect(await screen.findByText("Set")).toBeTruthy();
    expect(screen.queryByDisplayValue("pw")).toBeNull();
  });

  it("keeps encryption on for SQL Server when the form is left untouched", async () => {
    const { server, user } = open("/data-sources/new?kind=mssql");
    await screen.findByRole("textbox", { name: "Name" });
    await openSection(user, "TLS");
    expect(screen.getByRole("checkbox", { name: "Encrypt the connection" })).toHaveProperty(
      "checked",
      true,
    );
    await fill(user, screen.getByRole("textbox", { name: "Name" }), "ERP");
    await fill(user, screen.getByRole("textbox", { name: "Host" }), "sql.internal");
    await fill(user, screen.getByRole("textbox", { name: "Database" }), "erp");
    await fill(user, screen.getByRole("textbox", { name: "User name" }), "reader");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() =>
      expect(lastCall(server, "POST", "/datasources")?.body).toMatchObject({
        settings: { encrypt: true, trustServerCertificate: false, port: 1433 },
      }),
    );
  });

  it("offers exactly the Prometheus fields of the kind", async () => {
    const { user } = open("/data-sources/new");
    await pickKind(user, "Prometheus");
    await openSection(user, "Limits");
    for (const label of [
      "URL",
      "Basic auth user name (optional)",
      "Query time limit in seconds (optional)",
    ]) {
      expect(screen.getByRole("textbox", { name: label })).toBeTruthy();
    }
    expect(screen.getByLabelText("Bearer token (optional)").getAttribute("type")).toBe("password");
    expect(screen.getByLabelText("Basic auth password (optional)").getAttribute("type")).toBe(
      "password",
    );
    expect(screen.queryByText(/Access token|certificate check/)).toBeNull();
  });

  it("offers the profiles released for the organization, Direct by default", async () => {
    const { server, user } = open("/data-sources/new");
    server.areas.network.overview.profiles.push(
      profileView({ id: "firma", name: "Firma", shared: "all", host: "gw.firma.example:8443" }),
    );
    await pickKind(user, "Prometheus");
    const via = await screen.findByRole("combobox", { name: "Connect via" });
    await waitFor(() => expect(via.textContent).toContain("Direct (default)"));
    await fill(user, screen.getByRole("textbox", { name: "Name" }), "Partner");
    await fill(user, screen.getByRole("textbox", { name: "URL" }), "https://metrics.partner");
    await pickOption(user, via, "firma");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() => expect(adds(server)).toHaveLength(1));
    expect(adds(server)[0]?.body).toMatchObject({ settings: { networkProfile: "firma" } });
  });

  it("turns the profile off with the reason for a kind with its own driver", async () => {
    const { user } = open("/data-sources/new");
    await pickKind(user, "PostgreSQL");
    const via = await screen.findByRole("combobox", { name: "Connect via" });
    await waitFor(() => expect(via.matches(":disabled")).toBe(true));
    expect(screen.getByText(/connects with its own driver/)).toBeTruthy();
  });

  it("warns while the certificate check is off and names the CA certificate as the better way", async () => {
    const { server, user } = open("/data-sources/new");
    await pickKind(user, "Prometheus");
    await fill(user, screen.getByRole("textbox", { name: "Name" }), "Intranet");
    await fill(user, screen.getByRole("textbox", { name: "URL" }), "https://metrics.intranet");
    await openSection(user, "TLS");
    expect(screen.getByText(/Better: enter your server’s CA certificate/)).toBeTruthy();
    expect(
      screen.queryByText(
        /does not check who answers: whoever takes over the address reads passwords/,
      ),
    ).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Don’t verify certificate" }));
    expect(
      screen.getByText(
        /does not check who answers: whoever takes over the address reads passwords/,
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() =>
      expect(lastCall(server, "POST", "/datasources")?.body).toMatchObject({
        settings: { url: "https://metrics.intranet", tlsSkipVerify: true },
      }),
    );
  });

  it("trusts the certificate a failed test read, for the next save", async () => {
    const sha = "4f".repeat(32);
    const { server, user } = open("/data-sources/new");
    server.areas.datasources.testHealth = {
      ok: false,
      reason: "source.error",
      message: "invalid peer certificate: UnknownIssuer",
      latencyMs: 12,
      code: "datasource_error",
      certificate: {
        server: "zbx.labor.intern:443",
        sha256: sha,
        subject: "CN=zbx.labor.intern",
        issuer: "CN=zbx.labor.intern",
        notAfterMs: Date.UTC(2031, 2, 31),
      },
    };
    await pickKind(user, "Prometheus");
    await fill(user, screen.getByRole("textbox", { name: "Name" }), "Labor");
    await fill(user, screen.getByRole("textbox", { name: "URL" }), "https://zbx.labor.intern");
    // No raw text box for the fingerprint: it shows only once a certificate is trusted.
    expect(screen.queryByRole("textbox", { name: /Trusted certificate/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await user.click(await screen.findByRole("button", { name: "Trust this certificate…" }));
    const dialog = await screen.findByRole("dialog", { name: "Trust this certificate" });
    expect(within(dialog).getByText(sha)).toBeTruthy();
    expect(within(dialog).getByText("zbx.labor.intern:443")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Trust" }));
    const row = await screen.findByRole("group", { name: "Trusted certificate" });
    expect(row.textContent).toContain(`${sha.slice(0, 16)}…`);
    expect(row.textContent).toContain("Applies once you save.");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() =>
      expect(lastCall(server, "POST", "/datasources")?.body).toMatchObject({
        settings: { url: "https://zbx.labor.intern", tlsPinSha256: sha },
      }),
    );
  });

  it("offers no trust while the certificate check is off", async () => {
    const { server, user } = open("/data-sources/new");
    server.areas.datasources.testHealth = {
      ok: false,
      message: "invalid peer certificate",
      latencyMs: 12,
      code: "datasource_error",
      certificate: {
        server: "zbx.labor.intern:443",
        sha256: "4f".repeat(32),
        subject: "",
        issuer: "",
        notAfterMs: null,
      },
    };
    await pickKind(user, "Prometheus");
    await fill(user, screen.getByRole("textbox", { name: "Name" }), "Labor");
    await fill(user, screen.getByRole("textbox", { name: "URL" }), "https://zbx.labor.intern");
    await openSection(user, "TLS");
    await user.click(screen.getByRole("checkbox", { name: "Don’t verify certificate" }));
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("The connection failed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Trust this certificate…" })).toBeNull();
  });

  it("removes the trusted certificate of a stored source with the next save", async () => {
    const sha = "4f".repeat(32);
    const server = installFakeServer({ signedIn: true, user: asRole("admin") });
    const source = server.areas.datasources.datasources.find((d) => d.id === "ds-prom");
    if (source !== undefined) source.settings.tlsPinSha256 = sha;
    const { user } = renderApp("/data-sources/ds-prom");
    await screen.findByRole("button", { name: /^TLS/ });
    await openSection(user, "TLS");
    const row = await screen.findByRole("group", { name: "Trusted certificate" });
    expect(row.textContent).toContain(`${sha.slice(0, 16)}…`);
    await user.click(within(row).getByRole("button", { name: "Remove" }));
    expect(row.textContent).toContain("removed when you save");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastCall(server, "PATCH", "/datasources/ds-prom")).toBeDefined());
    const body = lastCall(server, "PATCH", "/datasources/ds-prom")?.body as
      | { settings?: Record<string, unknown> }
      | undefined;
    expect(body?.settings).toEqual({ url: "http://prometheus:9090" });
  });

  it("turns a switch off that the deployment hides, so a stored one is not kept unseen", async () => {
    const { server, user } = open("/data-sources/ds-jira");
    const shownOn = { field: "deployment", value: "datacenter" };
    server.areas.datasources.pluginKinds.push({
      kind: "jira",
      name: "Jira",
      shapes: ["frame"],
      hintKey: "datasources.kinds.jira.hint",
      settings: [
        {
          name: "deployment",
          labelKey: "datasources.settings.jiraDeployment",
          type: "select",
          required: true,
          secret: false,
          target: true,
          options: ["cloud", "datacenter"],
          default: "cloud",
        },
        {
          name: "url",
          labelKey: "datasources.settings.url",
          type: "string",
          required: true,
          secret: false,
          target: true,
        },
        {
          name: "caCert",
          labelKey: "datasources.settings.caCert",
          type: "text",
          required: false,
          secret: false,
          target: true,
          showWhen: shownOn,
        },
        {
          name: "tlsSkipVerify",
          labelKey: "datasources.settings.tlsSkipVerify",
          type: "bool",
          required: false,
          secret: false,
          target: true,
          default: false,
          showWhen: shownOn,
        },
      ],
    });
    server.areas.datasources.datasources.push({
      id: "ds-jira",
      name: "Jira intern",
      kind: "jira",
      settings: { deployment: "datacenter", url: "https://jira.intern", tlsSkipVerify: true },
      secrets: {},
      createdAt: 1,
      updatedAt: 1,
    });
    const deployment = () => screen.getByRole("combobox", { name: /Where does your Jira run/ });
    await screen.findByRole("combobox", { name: /Where does your Jira run/ });
    await openSection(user, "TLS");
    expect(screen.getByRole("checkbox", { name: "Don’t verify certificate" })).toHaveProperty(
      "checked",
      true,
    );
    await pickOption(user, deployment(), "Jira Cloud");
    expect(screen.queryByRole("checkbox", { name: "Don’t verify certificate" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    const body = lastCall(server, "PATCH", "ds-jira")?.body as {
      settings: Record<string, unknown>;
    };
    expect(body.settings).toEqual({ deployment: "cloud", url: "https://jira.intern" });
    // Back on Data Center the switch starts off.
    await pickOption(user, deployment(), "Data Center / Server");
    await openSection(user, "TLS");
    expect(screen.getByRole("checkbox", { name: "Don’t verify certificate" })).toHaveProperty(
      "checked",
      false,
    );
  });

  it("warns that credentials go unencrypted over plain http", async () => {
    const { user } = open("/data-sources/new");
    await pickKind(user, "Prometheus");
    const url = screen.getByRole("textbox", { name: "URL" });
    await fill(user, url, "https://metrics.intranet");
    expect(screen.queryByText(/passwords and tokens are sent unencrypted/)).toBeNull();
    await user.clear(url);
    await fill(user, url, "http://metrics.intranet:9090");
    expect(screen.getByText(/passwords and tokens are sent unencrypted/)).toBeTruthy();
  });

  it("groups the kinds, finds them by search and shows the steps", async () => {
    const { user } = open("/data-sources/new");
    const tables = await screen.findByRole("list", { name: "Tables (SQL)" });
    expect(within(tables).getByRole("link", { name: "PostgreSQL" })).toBeTruthy();
    const steps = screen.getByRole("list", { name: "Steps" });
    expect(within(steps).getByText("Kind").closest("li")?.getAttribute("aria-current")).toBe(
      "step",
    );
    await user.type(screen.getByRole("searchbox", { name: /Search, such as/ }), "graph");
    expect(screen.queryByRole("list", { name: "Tables (SQL)" })).toBeNull();
    expect(screen.getByRole("link", { name: "Neo4j" })).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Neo4j" }));
    await screen.findByRole("heading", { name: "Connect Neo4j" });
    expect(screen.getByRole("link", { name: "Neo4j" }).getAttribute("aria-current")).toBe("page");
    expect(within(steps).getByText("Connection").closest("li")?.getAttribute("aria-current")).toBe(
      "step",
    );
    expect(within(steps).getByText("(done)")).toBeTruthy();
    // Neo4j has no connection string here: only the fields.
    expect(screen.queryByRole("radio", { name: "Connection string" })).toBeNull();
    expect(screen.getByText("Not tested yet")).toBeTruthy();
  });

  it("fills the fields from a pasted connection string, the password as a secret", async () => {
    const { server, user } = open("/data-sources/new?kind=postgres");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Shop");
    // Without a host there is no string to show yet.
    expect(screen.getByText("Enter a host to see the connection as a string.")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Connection string" }));
    const text = screen.getByRole("textbox", { name: "Connection string" });
    await user.clear(text);
    await user.click(text);
    // An unescaped @ in the password: the login ends at the last @.
    await user.paste("postgres://kalzit:se@cret@db.intern:6543/shop?sslmode=require");
    // The password left the box: only the mask stays visible.
    expect((text as HTMLInputElement).value).toBe(
      "postgres://kalzit:••••••••@db.intern:6543/shop?sslmode=require",
    );
    await user.click(screen.getByRole("radio", { name: "Fields" }));
    expect(screen.getByRole("textbox", { name: "Host" })).toHaveProperty("value", "db.intern");
    expect(
      screen.getByText(/postgres:\/\/kalzit:•+@db\.intern:6543\/shop\?sslmode=require/),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() =>
      expect(lastCall(server, "POST", "/datasources")?.body).toEqual({
        name: "Shop",
        kind: "postgres",
        settings: {
          host: "db.intern",
          port: 6543,
          database: "shop",
          user: "kalzit",
          sslMode: "require",
          tlsSkipVerify: false,
        },
        secrets: { password: "se@cret" },
      }),
    );
  });

  it("takes back a pasted password when the string no longer has one", async () => {
    const { server, user } = open("/data-sources/new?kind=postgres");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Shop");
    await user.click(screen.getByRole("radio", { name: "Connection string" }));
    const text = screen.getByRole("textbox", { name: "Connection string" });
    await user.clear(text);
    await user.click(text);
    await user.paste("postgres://kalzit:secret@db.intern/shop");
    await user.clear(text);
    await user.click(text);
    await user.paste("postgres://kalzit@db.intern/shop");
    expect(screen.getByLabelText("Password (optional)")).toHaveProperty("value", "");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() =>
      expect(lastCall(server, "POST", "/datasources")?.body).toMatchObject({ secrets: {} }),
    );
  });

  it("keeps the TLS mode when a pasted string leaves it out", async () => {
    const { user } = open("/data-sources/new?kind=postgres");
    await screen.findByRole("textbox", { name: "Name" });
    await openSection(user, "TLS");
    await pickOption(user, screen.getByRole("combobox", { name: "TLS mode" }), "verify-full");
    await user.click(screen.getByRole("radio", { name: "Connection string" }));
    const text = screen.getByRole("textbox", { name: "Connection string" });
    await user.clear(text);
    await user.click(text);
    await user.paste("postgres://kalzit@db.intern/shop");
    expect(screen.getByRole("combobox", { name: "TLS mode" })).toHaveProperty(
      "value",
      "verify-full",
    );
  });

  it("does not save while the connection string cannot be read", async () => {
    const { server, user } = open("/data-sources/new?kind=postgres");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Shop");
    await user.click(screen.getByRole("radio", { name: "Connection string" }));
    const text = screen.getByRole("textbox", { name: "Connection string" });
    await user.clear(text);
    await user.click(text);
    await user.paste("postgres://kalzit@db.intern/shop?sslmode=sometimes");
    expect(screen.getByText(/The value of sslmode is not one this kind accepts/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() => expect(document.activeElement).toBe(text));
    expect(text.getAttribute("aria-invalid")).toBe("true");
    expect(lastCall(server, "POST", "/datasources")).toBeUndefined();
  });

  it("tests what is entered before anything is saved", async () => {
    const { server, user, location } = open("/data-sources/new?kind=sqlite");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Local");
    await fill(
      user,
      screen.getByRole("textbox", { name: "Absolute path of the file" }),
      "/data/a.db",
    );
    await user.click(formTest());
    expect(await screen.findByText(/Connected in \d+ ms/)).toBeTruthy();
    expect(server.areas.datasources.tests).toEqual([
      { kind: "sqlite", settings: { path: "/data/a.db" }, secrets: {} },
    ]);
    // Nothing was stored and the form is still there.
    expect(adds(server)).toEqual([]);
    expect(server.areas.datasources.datasources.some((d) => d.name === "Local")).toBe(false);
    expect(location().pathname).toBe("/data-sources/new");
    // Saving is its own step, without another test of the unsaved settings; the passing test
    // then counts for the stored source, which is tested once so the server keeps the result.
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() => expect(location().pathname).toBe("/data-sources/ds-new-1"));
    expect(server.areas.datasources.tests).toHaveLength(1);
    expect(server.calls.filter((call) => call.path.endsWith("/health"))).toEqual([
      expect.objectContaining({ method: "POST", path: "/api/orgs/o1/datasources/ds-new-1/health" }),
    ]);
  });

  it("shows a failed test and the secrets it sent only once to the test route", async () => {
    const { server, user } = open("/data-sources/new?kind=postgres");
    server.areas.datasources.testHealth = {
      ok: false,
      message: "password authentication failed",
      latencyMs: 4,
    };
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Shop");
    await fill(user, screen.getByRole("textbox", { name: "Host" }), "db.intern");
    await fill(user, screen.getByRole("textbox", { name: "Database" }), "shop");
    await fill(user, screen.getByRole("textbox", { name: "User name" }), "leser");
    await fill(user, screen.getByLabelText("Password (optional)"), "Geheim-1");
    await user.click(formTest());
    expect(await screen.findByText("The connection failed")).toBeTruthy();
    expect(server.areas.datasources.tests[0]).toMatchObject({
      kind: "postgres",
      secrets: { password: "Geheim-1" },
    });
    expect(adds(server)).toEqual([]);
  });

  it("says when the test could not run", async () => {
    const { server, user, location } = open("/data-sources/new?kind=sqlite");
    server.failNext("/api/orgs/o1/datasources/test", 429, "rate_limited", "POST");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Local");
    await fill(
      user,
      screen.getByRole("textbox", { name: "Absolute path of the file" }),
      "/data/a.db",
    );
    await user.click(formTest());
    expect((await screen.findAllByRole("status")).some((el) => el.textContent !== "")).toBe(true);
    expect(location().pathname).toBe("/data-sources/new");
    expect(adds(server)).toEqual([]);
  });

  it("stays on the form when saving fails", async () => {
    const { server, user, location } = open("/data-sources/new?kind=sqlite");
    server.failNext("/api/orgs/o1/datasources", 503, "busy", "POST");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Local");
    await fill(
      user,
      screen.getByRole("textbox", { name: "Absolute path of the file" }),
      "/data/a.db",
    );
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    expect((await screen.findAllByRole("alert")).length).toBeGreaterThan(0);
    expect(location().pathname).toBe("/data-sources/new");
    expect(lastCall(server, "POST", "/health")).toBeUndefined();
  });

  it("opens a closed section that holds a field with an error", async () => {
    const { user } = open("/data-sources/new?kind=postgres");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Shop");
    await user.click(screen.getByRole("button", { name: /^Connection(?! string)/ }));
    expect(screen.queryByRole("textbox", { name: "Host" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    const host = await screen.findByRole("textbox", { name: "Host" });
    expect(host.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(host));
  });

  it("sums up the switched-on cache as a short chip that keeps the option's full name", async () => {
    const sqlite = FAKE_KINDS.find((kind) => kind.kind === "sqlite");
    sqlite?.settings.push({
      name: "cacheEnabled",
      labelKey: "datasources.settings.cacheEnabled",
      type: "bool",
      required: false,
      secret: false,
      target: false,
      default: true,
    });
    // A switch without a short text, for comparison.
    sqlite?.settings.push({
      name: "encrypt",
      labelKey: "datasources.settings.encrypt",
      type: "bool",
      required: false,
      secret: false,
      target: false,
      default: true,
    });
    try {
      open("/data-sources/new?kind=sqlite");
      await screen.findByRole("textbox", { name: "Name" });
      // The button is still named by the full label; the chip shows the short text.
      const cache = screen.getByRole("button", { name: "Cache Cache answers on the server" });
      const chip = within(cache).getByText("Query cache");
      expect(chip.getAttribute("aria-hidden")).toBe("true");
      expect(chip.parentElement?.getAttribute("title")).toBe("Cache answers on the server");
      // Without a short text the chip is the label itself: no tooltip, no hidden second copy.
      const tls = screen.getByRole("button", { name: "TLS Encrypt the connection" });
      const plain = within(tls).getByText("Encrypt the connection");
      expect(plain.className).toBe("ds-chip");
      expect(plain.hasAttribute("title")).toBe(false);
      expect(plain.children.length).toBe(0);
      expect(tls.querySelector(".visually-hidden")).toBeNull();
    } finally {
      sqlite?.settings.pop();
      sqlite?.settings.pop();
    }
  });

  it("shows a setting this UI does not know under Behavior, summed up when changed", async () => {
    const sqlite = FAKE_KINDS.find((kind) => kind.kind === "sqlite");
    sqlite?.settings.push({
      name: "journalMode",
      labelKey: "datasources.settings.journalMode",
      type: "string",
      required: false,
      secret: false,
      target: false,
      default: "wal",
    });
    try {
      const { user } = open("/data-sources/new?kind=sqlite");
      await screen.findByRole("textbox", { name: "Name" });
      // At its default the closed section shows no summary.
      const behavior = screen.getByRole("button", { name: "Behavior" });
      await user.click(behavior);
      const field = screen.getByRole("textbox", { name: "journalMode (optional)" });
      await user.clear(field);
      await user.type(field, "delete");
      await user.click(behavior);
      expect(screen.getByRole("button", { name: "Behavior delete" })).toBeTruthy();
    } finally {
      sqlite?.settings.pop();
    }
  });
  it("asks for whole numbers and shows refused targets and taken names at their fields", async () => {
    const { user } = open("/data-sources/new?kind=postgres");
    const name = await screen.findByRole("textbox", { name: "Name" });
    const port = screen.getByRole("textbox", { name: "Port (optional)" });
    await user.clear(port);
    await fill(user, port, "54.3");
    await fill(user, name, "Sales DB");
    await fill(user, screen.getByRole("textbox", { name: "Host" }), "169.254.169.254");
    await fill(user, screen.getByRole("textbox", { name: "Database" }), "d");
    await fill(user, screen.getByRole("textbox", { name: "User name" }), "u");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    expect(screen.getByText("Enter a whole number of 0 or more.")).toBeTruthy();
    await user.clear(port);
    await fill(user, port, "70000");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    expect(screen.getByText("Enter a port between 1 and 65535.")).toBeTruthy();

    await user.clear(port);
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    const host = screen.getByRole("textbox", { name: "Host" });
    await waitFor(() => expect(host.getAttribute("aria-invalid")).toBe("true"));
    expect(screen.getByText(/does not allow connections to this address/)).toBeTruthy();

    await user.clear(host);
    await user.type(host, "db.internal");
    await user.click(screen.getByRole("button", { name: "Add data source" }));
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    expect(
      screen.getByText("Another data source already has this name. Choose a different one."),
    ).toBeTruthy();
  });
});

describe("editing a data source", () => {
  it("keeps a passed test's warning in view as a quiet notice", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    const passed = {
      ok: true,
      reason: "health.connected",
      params: { engine: "TigerGraph", version: "4.2.5" },
      message: "TigerGraph 4.2.5",
      latencyMs: 12,
      warnings: [{ reason: "tigergraph.auth_disabled", message: "REST++ answers without a token" }],
    };
    server.areas.datasources.health[PG_ID] = passed;
    server.areas.datasources.testHealth = passed;
    await screen.findByRole("textbox", { name: "Name" });
    await user.click(headerTest());
    const text = await screen.findByText(/REST\+\+ answers without a token, so anyone/);
    expect(screen.getByText("Needs attention")).toBeTruthy();
    // Once on the page, not again inside the test's result.
    expect(screen.getAllByText(/REST\+\+ answers without a token/)).toHaveLength(1);
    expect(text.closest("[role=status]")).toBeNull();
  });

  it("shows the warning of the test the server kept, also to a viewer who never tested", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PG_ID] = "query";
    const stored = server.areas.datasources.datasources.find((d) => d.id === PG_ID);
    if (stored === undefined) throw new Error("the fake has the PostgreSQL source");
    stored.lastTest = {
      ok: true,
      warnings: [{ reason: "tigergraph.auth_disabled", message: "REST++ answers without a token" }],
      testedAt: Date.UTC(2026, 9, 27),
    };
    renderApp(`/data-sources/${PG_ID}`);
    expect(await screen.findByText(/REST\+\+ answers without a token, so anyone/)).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
  });

  it("renames without sending settings, also for a source stored without defaults", async () => {
    const { server, user } = open("/data-sources/ds-lean");
    server.areas.datasources.datasources.push({
      id: "ds-lean",
      name: "Lean",
      kind: "postgres",
      // Stored without port and sslMode: the form shows their defaults, which are no change.
      settings: { host: "db.internal", database: "shop", user: "reader" },
      secrets: { password: "s3cret" },
      createdAt: 1,
      updatedAt: 1,
    });
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Shop");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(lastCall(server, "PATCH", "ds-lean")?.body).toEqual({
      name: "Shop",
      secrets: {},
      expectedUpdatedAt: 1,
    });
    const stored = server.areas.datasources.datasources.find((d) => d.id === "ds-lean");
    expect(stored?.settings).toEqual({ host: "db.internal", database: "shop", user: "reader" });
    expect(stored?.secrets).toEqual({ password: "s3cret" });
  });

  it("asks for stored secrets again when the target changes, as the contract requires", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    expect(await screen.findByText("Set")).toBeTruthy();
    // The stored TLS mode is shown, not the default; the closed section sums it up.
    expect(screen.getByRole("button", { name: /^TLS verify-full/ })).toBeTruthy();
    await openSection(user, "TLS");
    expect(screen.getByRole("combobox", { name: "TLS mode" })).toHaveProperty(
      "value",
      "verify-full",
    );
    const host = screen.getByRole("textbox", { name: "Host" });
    await user.clear(host);
    await user.type(host, "db2.internal");
    await user.click(screen.getByRole("button", { name: "Save" }));
    // Nothing is sent: the password field asks to be entered again.
    const password = await screen.findByLabelText("Password (optional)");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(/The connection target changed/)).toBeTruthy();
    expect(lastCall(server, "PATCH", PG_ID)).toBeUndefined();

    await user.type(password, "new-secret");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(lastCall(server, "PATCH", PG_ID)?.body).toMatchObject({
      settings: { host: "db2.internal", port: 5432, sslMode: "verify-full" },
      secrets: { password: "new-secret" },
    });
  });

  it("locks the target fields for an edit grant and still saves the name", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PROM_ID] = "edit";
    const { user } = renderApp(`/data-sources/${PROM_ID}`);
    const url = await screen.findByRole("textbox", { name: "URL" });
    expect(url).toHaveProperty("disabled", true);
    expect(screen.getByText(/only a data source admin can change/)).toBeTruthy();
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(name).toHaveProperty("disabled", false);
    await user.clear(name);
    await user.paste("Metrics 2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(server.areas.datasources.datasources.find((d) => d.id === PROM_ID)?.name).toBe(
      "Metrics 2",
    );
    // Write includes moving it to the trash; managing access needs admin rights on it.
    expect(screen.getByRole("button", { name: "Move to trash" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manage access…" })).toBeNull();
  });

  it("unlocks the target with changeTarget, independent of managing access", async () => {
    // A custom role that may change sources but not their grants.
    installFakeServer({
      signedIn: true,
      user: asRole("maintainer"),
      rolePermissions: { maintainer: ["datasources:read", "datasources:write"] },
    });
    renderApp(`/data-sources/${PROM_ID}`);
    const url = await screen.findByRole("textbox", { name: "URL" });
    expect(url).toHaveProperty("disabled", false);
    expect(screen.queryByText(/only a data source admin can change/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage access…" })).toBeNull();
  });

  it("says what a refused SQLite path needs", async () => {
    const { server, user } = open("/data-sources/ds-lite");
    server.areas.datasources.datasources.push({
      id: "ds-lite",
      name: "Shop",
      kind: "sqlite",
      settings: { path: "/data/shop.db" },
      secrets: {},
      createdAt: 1,
      updatedAt: 1,
    });
    const path = await screen.findByRole("textbox", { name: "Absolute path of the file" });
    // The fake refuses files outside /data with the reason target.sqlite_path_refused.
    await user.clear(path);
    await user.paste("/etc/shadow.db");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/folder the server admin allowed for SQLite/)).toBeTruthy();
  });

  it("explains a target change refused after the admin grant was lowered", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PROM_ID] = "admin";
    const { user } = renderApp(`/data-sources/${PROM_ID}`);
    // The name is no target, so the edit grant is enough for it.
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await fill(user, name, "Metrics 2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    // The saved source loads again into a fresh form; meanwhile an admin lowers the grant.
    const url = await screen.findByRole("textbox", { name: "URL" });
    server.areas.datasources.grants[PROM_ID] = "edit";
    await user.clear(url);
    await fill(user, url, "http://prometheus-2:9090");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/but not where it connects/)).toBeTruthy();
    expect(server.areas.datasources.datasources.find((d) => d.id === PROM_ID)?.name).toBe(
      "Metrics 2",
    );
  });

  it("removes a secret without touching the settings", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    expect(screen.getByText("Will be removed on save")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(lastCall(server, "PATCH", PG_ID)?.body).toEqual({
        name: "Sales DB",
        secrets: { password: null },
        expectedUpdatedAt: expect.any(Number),
      }),
    );
    expect(server.areas.datasources.datasources[0]?.secrets).toEqual({});
  });

  it("shows a change saved by someone else in the meantime instead of overwriting it", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Mine");
    // Someone else renames the source after this page loaded.
    const stored = server.areas.datasources.datasources.find((d) => d.id === PG_ID);
    if (stored === undefined) throw new Error("no source");
    stored.name = "Theirs";
    stored.updatedAt += 1;
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "Changed in the meantime" });
    expect(dialog.textContent).toMatch(/Someone else saved “Theirs”/);
    expect(stored.name).toBe("Theirs");
    // Loading the saved version shows it in the form.
    await user.click(screen.getByRole("button", { name: "Load saved version" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByDisplayValue("Theirs")).toBeTruthy();

    // A second stale save, this time put through over the stored source.
    const field = screen.getByRole("textbox", { name: "Name" });
    await user.clear(field);
    await user.type(field, "Mine");
    stored.name = "Theirs again";
    stored.updatedAt += 1;
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Save mine over it" }));
    await screen.findByText("Saved.");
    expect(stored.name).toBe("Mine");
    expect(lastCall(server, "PATCH", PG_ID)?.body).toMatchObject({ name: "Mine" });
  });

  it("does not delete a source someone else changed since the page loaded", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    await user.click(await screen.findByRole("button", { name: "Move to trash" }));
    const stored = server.areas.datasources.datasources.find((d) => d.id === PG_ID);
    if (stored === undefined) throw new Error("no source");
    stored.updatedAt += 1;
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("dialog", { name: "Changed in the meantime" });
    expect(stored.deletedAt).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "Delete anyway" }));
    await waitFor(() => expect(stored.deletedAt).toBeDefined());
  });

  it("shows the server's demand for a secret it stored in the meantime at that field", async () => {
    const { server, user } = open("/data-sources/ds-prom");
    const url = await screen.findByRole("textbox", { name: "URL" });
    // Someone else stored a token after this page loaded; the page does not know it.
    const prom = server.areas.datasources.datasources.find((d) => d.id === "ds-prom");
    if (prom !== undefined) {
      prom.secrets.bearerToken = "t0k3n";
    }
    await user.clear(url);
    await fill(user, url, "http://prometheus-2:9090");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const token = await screen.findByLabelText("Bearer token (optional)");
    await waitFor(() => expect(token.getAttribute("aria-invalid")).toBe("true"));
    expect(screen.getByText(/The connection target changed/)).toBeTruthy();
  });

  it("tests the connection of the saved source and, from the form, unsaved changes", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    await user.click(
      (await screen.findAllByRole("button", { name: "Test connection" }))[0] as HTMLElement,
    );
    expect(await screen.findByText("Connected in 12 ms")).toBeTruthy();
    // The health reason with its params, in the UI's language.
    expect(screen.getByText("Connected to PostgreSQL 17.2.")).toBeTruthy();

    server.areas.datasources.health[PG_ID] = {
      ok: false,
      message: "no route to host",
      latencyMs: 3,
      code: "datasource_target_blocked",
    };
    // The row limit is no target, so no secret has to be entered again.
    await openSection(user, "Limits");
    await user.type(screen.getByRole("textbox", { name: "Row limit (optional)" }), "1000");
    server.areas.datasources.testHealth = server.areas.datasources.health[PG_ID] as never;
    await user.click(formTest());
    expect(await screen.findByText("The connection failed")).toBeTruthy();
    expect(screen.getByText(/does not allow connections to this address/)).toBeTruthy();
    expect(screen.getByText(/Tested with the settings you entered/)).toBeTruthy();
    // The changes were tested, not saved; unchanged secrets stay on the server.
    expect(server.areas.datasources.tests.at(-1)).toMatchObject({
      kind: "postgres",
      datasourceId: PG_ID,
      settings: { maxRows: 1000, host: "db.internal" },
      secrets: {},
    });
    expect(lastCall(server, "PATCH", PG_ID)).toBeUndefined();
    expect(server.areas.datasources.datasources.find((d) => d.id === PG_ID)?.settings.maxRows).toBe(
      undefined,
    );
  });

  it("drops the result of a test as soon as the form changes again", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    await screen.findByRole("textbox", { name: "Name" });
    await openSection(user, "Limits");
    await user.type(await screen.findByRole("textbox", { name: "Row limit (optional)" }), "1000");
    await user.click(formTest());
    expect(await screen.findByText(/Tested with the settings you entered/)).toBeTruthy();
    expect(server.areas.datasources.tests).toHaveLength(1);
    await user.type(screen.getByRole("textbox", { name: "Row limit (optional)" }), "0");
    await waitFor(() =>
      expect(screen.queryByText(/Tested with the settings you entered/)).toBeNull(),
    );
    expect(screen.queryByText(/Connected in \d+ ms/)).toBeNull();
  });

  it("drops the result of a test of a new source when its fields change", async () => {
    const { user } = open("/data-sources/new?kind=sqlite");
    await fill(user, await screen.findByRole("textbox", { name: "Name" }), "Local");
    await fill(
      user,
      screen.getByRole("textbox", { name: "Absolute path of the file" }),
      "/data/a.db",
    );
    await user.click(formTest());
    expect(await screen.findByText(/Connected in \d+ ms/)).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "Absolute path of the file" }), "x");
    await waitFor(() => expect(screen.queryByText(/Connected in \d+ ms/)).toBeNull());
    expect(screen.getByText("Not tested yet")).toBeTruthy();
  });

  it("tests the stored settings from the form when nothing was changed", async () => {
    const { server, user } = open(`/data-sources/${PG_ID}`);
    await user.click(
      (await screen.findAllByRole("button", { name: "Test connection" })).at(-1) as HTMLElement,
    );
    expect(await screen.findByText("Connected in 7 ms")).toBeTruthy();
    expect(server.areas.datasources.tests.at(-1)).toEqual({
      kind: "postgres",
      datasourceId: PG_ID,
      secrets: {},
    });
    expect(screen.queryByText(/Tested with the settings you entered/)).toBeNull();
  });

  it("moves a data source to the trash, lists it there and restores it", async () => {
    const { server, user, location } = open(`/data-sources/${PG_ID}`);
    await user.click(await screen.findByRole("button", { name: "Move to trash" }));
    const dialog = screen.getByRole("dialog", { name: "Delete data source?" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    const before = server.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await screen.findByText(/The data source moved to the trash/);
    expect(location().pathname).toBe("/data-sources");
    // The page of the deleted source does not load it again on the way out: that request
    // could only answer 404 and would flash "not found" before the list appears.
    const reloads = server.calls
      .slice(before)
      .filter((call) => call.method === "GET" && call.path.includes(`/datasources/${PG_ID}`));
    expect(reloads).toEqual([]);
    expect(screen.queryByRole("link", { name: "Sales DB" })).toBeNull();

    await user.click(screen.getByRole("link", { name: "Trash" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Data source trash" }),
    ).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Restore “Sales DB”" }));
    await waitFor(() => expect(server.areas.datasources.datasources[0]?.deletedAt).toBeUndefined());
    expect(await screen.findByText("The trash is empty")).toBeTruthy();
  });

  it("deletes a data source in the trash for good after asking", async () => {
    const { server, user } = open("/data-sources");
    const stored = server.areas.datasources.datasources.find((d) => d.id === PG_ID);
    if (stored === undefined) throw new Error("no source");
    stored.deletedAt = Date.now();
    await user.click(await screen.findByRole("link", { name: "Trash" }));
    await user.click(await screen.findByRole("button", { name: "Delete for good: “Sales DB”" }));
    const dialog = screen.getByRole("dialog", { name: "Delete for good?" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(lastCall(server, "DELETE", "/purge")).toBeUndefined();
    await user.click(within(dialog).getByRole("button", { name: "Delete for good" }));
    await waitFor(() =>
      expect(server.areas.datasources.datasources.some((d) => d.id === PG_ID)).toBe(false),
    );
    expect(await screen.findByText("The trash is empty")).toBeTruthy();
  });

  it("keeps a trashed source that dashboards still use and says why", async () => {
    const { server, user } = open("/data-sources");
    const stored = server.areas.datasources.datasources.find((d) => d.id === PG_ID);
    if (stored === undefined) throw new Error("no source");
    stored.deletedAt = Date.now();
    server.areas.datasources.purgeBlocked[PG_ID] = 2;
    await user.click(await screen.findByRole("link", { name: "Trash" }));
    await user.click(await screen.findByRole("button", { name: "Delete for good: “Sales DB”" }));
    await user.click(screen.getByRole("button", { name: "Delete for good" }));
    expect(
      await screen.findByText(/2 dashboards, 0 library panels and 0 alert rules still use/),
    ).toBeTruthy();
    // The dialog stays open, the source stays in the trash.
    expect(screen.getByRole("dialog", { name: "Delete for good?" })).toBeTruthy();
    expect(server.areas.datasources.datasources.some((d) => d.id === PG_ID)).toBe(true);
  });
});

describe("the data source page", () => {
  it("shows the source in its header with status, last test and actions", async () => {
    const { user } = open(`/data-sources/${PG_ID}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Sales DB" })).toBeTruthy();
    expect(screen.getByText("Not tested")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in Explore" })).toBeTruthy();
    await user.click(headerTest());
    expect(await screen.findByText(/^Tested at /)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    const menu = screen.getByRole("menu", { name: "More actions" });
    expect(within(menu).getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Move to trash" })).toBeTruthy();
    const overview = screen.getByRole("complementary", { name: "Overview" });
    expect(within(overview).getByText("PostgreSQL")).toBeTruthy();
    expect(within(overview).getByRole("button", { name: "Manage access…" })).toBeTruthy();
  });

  it("duplicates a source into the add page with its settings but not its secrets", async () => {
    const { user, location } = open(`/data-sources/${PG_ID}`);
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(location().pathname).toBe("/data-sources/new");
    expect(name).toHaveProperty("value", "Sales DB (copy)");
    expect(screen.getByRole("textbox", { name: "Host" })).toHaveProperty("value", "db.internal");
    expect(screen.getByLabelText("Password (optional)")).toHaveProperty("value", "");
  });

  it("asks before leaving with unsaved changes and stays when asked to", async () => {
    const { user, location } = open(`/data-sources/${PG_ID}`);
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.type(name, " 2");
    // Testing checks what is stored, so it waits for the change to be saved.
    expect(headerTest()).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("link", { name: "Cancel" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(location().pathname).toBe(`/data-sources/${PG_ID}`);
    await user.click(screen.getByRole("link", { name: "Cancel" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole(
        "button",
        { name: "Leave" },
      ),
    );
    await waitFor(() => expect(location().pathname).toBe("/data-sources"));
  });

  it("marks the locked sections for an edit grant", async () => {
    const server = installFakeServer({ signedIn: true, user: asRole("viewer") });
    server.areas.datasources.grants[PROM_ID] = "edit";
    renderApp(`/data-sources/${PROM_ID}`);
    const connection = await screen.findByRole("button", { name: /^Connection/ });
    expect(within(connection).getByText("Locked")).toBeTruthy();
  });
});
