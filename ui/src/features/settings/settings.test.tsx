import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { checkAccent } from "../../appearance/contrast";
import { setLanguage } from "../../i18n/i18n";
import { installFakeServer } from "../../test/fakeServer";
import { generatedUnion } from "../../test/generated";
import { renderApp } from "../../test/renderApp";
import { pickOption } from "../../test/select";
import { openAdmin, sent } from "../admin/test/openAdmin";
import { numberText, parseNumber } from "./rows";
import { buildIndex, search } from "./search";
import { SECTIONS } from "./sections";

function nav() {
  return screen.findByRole("navigation", { name: "Administration sections" });
}

/** The row of a setting, once its section has loaded. */
function row(id: string): Promise<HTMLElement> {
  return waitFor(() => {
    const element = document.getElementById(id);
    if (element === null) {
      throw new Error(`no row ${id}`);
    }
    return element;
  });
}

describe("settings shell", () => {
  it("lists the server's sections in their groups, the organization's after the switch", async () => {
    const { user } = await openAdmin("/admin/server/appearance", { isServerAdmin: true });
    const sections = await nav();
    for (const name of [
      "Appearance and brand",
      "General",
      "Network and HTTPS",
      "Outbound connections",
      "Sessions and security",
      "Sign-in",
      "Email",
      "Data sources and targets",
      "Storage and retention",
      "Updates",
      "Export and import",
    ]) {
      expect(within(sections).getByRole("link", { name }), name).toBeTruthy();
    }
    // Konto has a place of its own; the organization's sections are one switch away.
    expect(within(sections).queryByRole("link", { name: "Profile and language" })).toBeNull();
    expect(within(sections).queryByRole("link", { name: "Members" })).toBeNull();
    const current = within(sections).getByRole("link", { name: "Appearance and brand" });
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Appearance and brand" }),
    ).toBeTruthy();
    await user.click(within(sections).getByRole("radio", { name: "Organization" }));
    expect(await within(sections).findByRole("link", { name: "Members" })).toBeTruthy();
  });

  it("says where it is in the top bar: Administration, the level, then the section", async () => {
    await openAdmin("/admin/server/general", { isServerAdmin: true });
    const trail = await screen.findByRole("navigation", { name: "Breadcrumbs" });
    const up = within(trail).getByRole("link", { name: "Administration" });
    expect(up.getAttribute("href")).toBe("/admin");
    // Only the page itself is the current one, not the levels above it.
    expect(up.getAttribute("aria-current")).toBeNull();
    expect(within(trail).getByRole("link", { name: "Server" }).getAttribute("href")).toBe(
      "/admin/server",
    );
    await waitFor(() =>
      expect(within(trail).getByText("General").getAttribute("aria-current")).toBe("page"),
    );
    // The organization's level carries the organization's name.
    cleanup();
    await openAdmin("/admin/org/general", { isServerAdmin: true });
    const second = await screen.findByRole("navigation", { name: "Breadcrumbs" });
    expect(await within(second).findByRole("link", { name: "Analytical Engines" })).toBeTruthy();
  });

  it("names no section in the trail that the person may not open", async () => {
    await openAdmin("/admin/server/general", { isServerAdmin: false, permissions: [] });
    const trail = await screen.findByRole("navigation", { name: "Breadcrumbs" });
    expect(within(trail).getByText("Administration")).toBeTruthy();
    expect(within(trail).queryByText("General")).toBeNull();
  });

  it("refuses server sections to members, with no section list of the administration", async () => {
    await openAdmin("/admin/server/appearance", { isServerAdmin: false, permissions: [] });
    expect(await screen.findByRole("heading", { name: "No access" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Administration sections" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Appearance and brand" })).toBeNull();
  });

  it("scrolls the navigation to the current entry", async () => {
    const reveal = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    await openAdmin("/admin/server/transfer", { isServerAdmin: true });
    const sections = await nav();
    const current = within(sections).getByRole("link", { name: "Export and import" });
    expect(current.getAttribute("aria-current")).toBe("page");
    // The entry was measured to bring it into view.
    await waitFor(() =>
      expect(reveal.mock.contexts.some((element) => element === current)).toBe(true),
    );
    reveal.mockRestore();
  });

  it("does not break on a section address with a quote in it", async () => {
    await openAdmin('/admin/server/a"b', { isServerAdmin: true });
    const sections = await nav();
    expect(within(sections).getByRole("link", { name: "General" })).toBeTruthy();
    expect(within(sections).queryByRole("link", { current: "page" })).toBeNull();
  });

  it("moves between sections with the arrow keys", async () => {
    const { user } = await openAdmin("/admin/server/appearance", { isServerAdmin: true });
    const sections = await nav();
    within(sections).getByRole("link", { name: "Appearance and brand" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Network and HTTPS");
  });

  it("finds a setting by a German word in the English UI and jumps to its row", async () => {
    const { user } = await openAdmin("/account/profile", { isServerAdmin: true });
    const field = await screen.findByRole("combobox", { name: "Search settings" });
    await user.type(field, "Aufbewahrung");
    const results = screen.getByRole("listbox", { name: "Matching settings" });
    expect(within(results).getByRole("option", { name: /Audit log retention/ })).toBeTruthy();
    await user.clear(field);
    await user.type(field, "max_rows{Enter}");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Data sources and targets" }),
    ).toBeTruthy();
    await waitFor(async () =>
      expect((await row("datasources.max_rows")).className).toContain("settings-row--found"),
    );
  });

  it("says when nothing matches", async () => {
    const { user } = await openAdmin("/account/profile", { isServerAdmin: true });
    await user.type(await screen.findByRole("combobox", { name: "Search settings" }), "zzqx");
    expect(screen.getByText("No setting matches “zzqx”.")).toBeTruthy();
  });

  it("leads the old addresses to their sections", async () => {
    await openAdmin("/admin/server/appearance", { isServerAdmin: true });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Appearance and brand" }),
    ).toBeTruthy();
  });

  it("keeps the link to one setting through an old address", async () => {
    const { location } = await openAdmin("/admin/server/appearance#appearance.product_name", {
      isServerAdmin: true,
    });
    await waitFor(() => expect(location().pathname).toBe("/admin/server/appearance"));
    expect(location().hash).toBe("appearance.product_name");
    const sections = await nav();
    expect(
      within(sections)
        .getByRole("link", { name: "Appearance and brand" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("shows the sign-in page in the server's default theme when the visitor chose none", async () => {
    const server = installFakeServer({ signedIn: false });
    server.state.branding.defaultTheme = "dark";
    renderApp("/login");
    await screen.findByRole("heading", { name: "Sign in" });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    // Not remembered: a later default reaches the visitor too.
    expect(window.localStorage.getItem("kalzit.theme")).toBeNull();
  });

  it("places every setting of the registry in a section", () => {
    const placed = new Set(SECTIONS.flatMap((section) => section.keys ?? []));
    expect(generatedUnion("SettingKey").filter((key) => !placed.has(key as never))).toEqual([]);
  });

  it("searches only sections the user may open", () => {
    const access = {
      permissions: { has: () => false, isServerAdmin: false, loaded: true },
      orgId: undefined,
    };
    const index = buildIndex(SECTIONS, access);
    expect(search(index, "smtp")).toEqual([]);
    expect(search(index, "Tastenkürzel")[0]?.sectionId).toBe("shortcuts");
  });
});

describe("server settings rows", () => {
  it("shows the source of locked values as a badge", async () => {
    await openAdmin("/admin/server/datasources", { isServerAdmin: true });
    await screen.findByRole("heading", { level: 1, name: "Data sources and targets" });
    const timeout = within(await row("datasources.query_timeout_secs"));
    // One short word as the badge; the lock line says where the value is set.
    expect(timeout.getByText("locked")).toBeTruthy();
    expect(timeout.queryByText(/from kalzit\.toml/)).toBeNull();
    // The control stays, turned off, with the sentence that says where the value is set.
    const field = timeout.getByRole("textbox") as HTMLInputElement;
    expect(field.value).toBe("30");
    expect(field.matches(":disabled")).toBe(true);
    const hint = timeout.getByText(
      "Set in kalzit.toml. Change it there; it cannot be changed here.",
    );
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(hint.id);
    const free = within(await row("datasources.max_rows")).getByRole("textbox");
    expect(free.matches(":disabled")).toBe(false);
  });

  it("commits nothing from a locked value, so there is nothing to undo", async () => {
    const { user, server } = await openAdmin("/admin/server/datasources", { isServerAdmin: true });
    const timeout = within(await row("datasources.query_timeout_secs"));
    const field = timeout.getByRole("textbox");
    await user.click(field);
    await user.keyboard("45{Enter}");
    expect(sent(server, "PATCH")).toEqual([]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("names where a value from the environment or the configuration only is set", async () => {
    await openAdmin("/admin/server/storage", { isServerAdmin: true });
    const retention = within(await row("audit.retention_days"));
    expect(
      retention.getByText(/^Set by an environment variable \(KALZIT_\*\)\. Change it there/),
    ).toBeTruthy();
    expect(retention.getByRole("textbox").matches(":disabled")).toBe(true);
  });

  it("names a long choice in the select's title, so a cut value stays readable", async () => {
    const long = "America/Argentina/ComodRivadavia";
    await openAdmin("/admin/server/general", {
      isServerAdmin: true,
      setup: (admin) => {
        admin.serverSettings.push({
          key: "appearance.time_zone",
          scope: "server",
          value: long,
          default: "browser",
          source: "database",
          editable: true,
          version: 1,
          description: "",
          updatedAt: null,
          updatedBy: null,
        });
      },
    });
    const zone = (await screen.findByRole("combobox", {
      name: "Time zone",
    })) as HTMLSelectElement;
    expect(zone.value).toBe(long);
    expect(zone.title).toBe(long);
    expect(zone.classList.contains("settings-select")).toBe(true);
  });

  it("sets the days of the data source trash, and shows the plugin folder from the configuration", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/storage", {
      isServerAdmin: true,
      setup: (admin) => {
        const base = {
          scope: "server" as const,
          version: 0,
          description: "",
          updatedAt: null,
          updatedBy: null,
        };
        admin.serverSettings.push(
          {
            ...base,
            key: "datasources.trash_retention_days",
            value: 30,
            default: 30,
            source: "default",
            editable: true,
          },
          {
            ...base,
            key: "paths.plugins_dir",
            value: "/srv/kalzit/plugins",
            default: "",
            source: "file",
            editable: false,
          },
        );
      },
    });
    await screen.findByRole("heading", { level: 1, name: "Storage and retention" });
    const trash = within(await row("datasources.trash_retention_days"));
    expect(trash.getByText("Data source trash (days)")).toBeTruthy();
    const days = trash.getByRole("textbox") as HTMLInputElement;
    expect(days.value).toBe("30");
    await user.clear(days);
    await user.type(days, "14{Enter}");
    await waitFor(() =>
      expect(
        admin.serverSettings.find((s) => s.key === "datasources.trash_retention_days")?.value,
      ).toBe(14),
    );
    expect(sent(server, "PATCH")).toEqual(["/api/admin/settings/datasources.trash_retention_days"]);

    const folder = within(await row("paths.plugins_dir"));
    expect(folder.getByText("Plugin folder")).toBeTruthy();
    expect(folder.getByText("locked")).toBeTruthy();
    const path = folder.getByRole("textbox") as HTMLInputElement;
    expect(path.value).toBe("/srv/kalzit/plugins");
    expect(path.matches(":disabled")).toBe(true);
    expect(
      folder.getByText("Set in kalzit.toml. Change it there; it cannot be changed here."),
    ).toBeTruthy();
  });

  it("shows the updates and their remaining settings on one page", async () => {
    await openAdmin("/admin/server/updates", { isServerAdmin: true });
    await screen.findByRole("heading", { level: 1, name: "Updates" });
    // Channel, check and window are the page's own; no pointer to a page elsewhere.
    expect(screen.queryByText(/^Channel, daily check and maintenance window are set/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Open Updates" })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.getElementById("updates.channel")).toBeNull();
  });

  it("shows the query cache now and empties it", async () => {
    const { user, server, admin } = await openAdmin("/admin/server/datasources", {
      isServerAdmin: true,
    });
    const status = await screen.findByText(/12 answers kept/);
    expect(status.textContent).toBe(
      "12 answers kept, 3.4 MB of 268.4 MB. 75% of 40 loads came from the cache (30) since the server started.",
    );
    await user.click(screen.getByRole("button", { name: "Empty cache" }));
    await waitFor(() => expect(admin.queryCache.entries).toBe(0));
    expect(sent(server, "DELETE")).toEqual(["/api/admin/query-cache"]);
    expect(await screen.findByText(/^0 answers kept/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Empty cache" })).toHaveProperty("disabled", true);
  });

  it("names a value from the environment and one from the configuration only", async () => {
    await openAdmin("/admin/server/storage", { isServerAdmin: true });
    await screen.findByRole("heading", { level: 1, name: "Storage and retention" });
    const retention = within(await row("audit.retention_days"));
    expect(retention.getByText("locked")).toBeTruthy();
    expect(retention.getByText(/^Set by an environment variable/)).toBeTruthy();
  });

  it("focuses a locked row when a search jumps to it", async () => {
    await openAdmin("/admin/server/datasources#datasources.query_timeout_secs", {
      isServerAdmin: true,
    });
    const timeout = await row("datasources.query_timeout_secs");
    // Its control is turned off and cannot take the focus, so the row does.
    await waitFor(() => expect(document.activeElement).toBe(timeout));
  });

  it("puts the update settings found by search on the Updates page", () => {
    const access = {
      permissions: { has: () => true, isServerAdmin: true, loaded: true },
      orgId: undefined,
    };
    const index = buildIndex(SECTIONS, access);
    const found = search(index, "updates.window")[0];
    expect(found).toMatchObject({ rowId: "updates.window", page: "/admin/server/updates" });
    expect(search(index, "updates.keep_versions")[0]?.page).toBeUndefined();
  });

  it("applies the default theme at once, with undo", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
    });
    const theme = await screen.findByRole("radiogroup", { name: "Default mode" });
    expect(
      within(theme)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Light", "Dark", "System", "High contrast"]);
    await user.click(within(theme).getByRole("radio", { name: "Dark" }));
    expect(await screen.findByText("“Default mode” was saved.")).toBeTruthy();
    const stored = admin.serverSettings.find((s) => s.key === "appearance.default_theme");
    expect(stored).toMatchObject({ value: "dark", version: 1 });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    // It had no value of its own: undo resets it rather than storing a copy of the default.
    await waitFor(() =>
      expect(stored).toMatchObject({ value: "system", version: 2, source: "default" }),
    );
    const batches = server.calls.filter((call) => call.path === "/api/admin/settings/batch");
    expect(batches.at(-1)?.body).toEqual({
      changes: [{ key: "appearance.default_theme", reset: true, version: 1 }],
    });
  });

  it("sets the default light and dark variant beside the mode", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
    });
    const light = await screen.findByRole("radiogroup", { name: "Light variant" });
    expect(
      within(light)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Light", "Paper", "Calcite"]);
    const dark = screen.getByRole("radiogroup", { name: "Dark variant" });
    expect(
      within(dark)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Dark", "Graphite", "Night"]);
    await user.click(within(light).getByRole("radio", { name: "Paper" }));
    expect(await screen.findByText("“Light variant” was saved.")).toBeTruthy();
    const stored = admin.serverSettings.find((s) => s.key === "appearance.default_theme_light");
    expect(stored).toMatchObject({ value: "paper", version: 1 });
    expect(server.state.preferences.defaults.themeLight).toBe("paper");
    // Someone without a variant of their own sees the new default at once.
    await waitFor(() => expect(document.documentElement.dataset.light).toBe("paper"));
  });

  it("turns the line on the product before sign-in off at once, with undo", async () => {
    const { user, admin } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
      setup: (state) => {
        state.serverSettings.push({
          key: "signin.product_line",
          scope: "server",
          value: true,
          default: true,
          source: "default",
          editable: true,
          version: 0,
          description: "The setting signin.product_line",
          updatedAt: null,
          updatedBy: null,
        });
      },
    });
    const line = await screen.findByRole("switch", { name: "Product line before sign-in" });
    expect((line as HTMLInputElement).checked).toBe(true);
    await user.click(line);
    expect(await screen.findByText("“Product line before sign-in” was saved.")).toBeTruthy();
    const stored = admin.serverSettings.find((s) => s.key === "signin.product_line");
    expect(stored).toMatchObject({ value: false, version: 1 });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored).toMatchObject({ value: true, version: 2 }));
  });

  it("turns the picture next to the sign-in form off at once, with undo", async () => {
    const { user, admin } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
      setup: (state) => {
        state.serverSettings.push({
          key: "signin.backdrop",
          scope: "server",
          value: true,
          default: true,
          source: "default",
          editable: true,
          version: 0,
          description: "The setting signin.backdrop",
          updatedAt: null,
          updatedBy: null,
        });
      },
    });
    const picture = await screen.findByRole("switch", { name: "Picture next to the sign-in form" });
    expect((picture as HTMLInputElement).checked).toBe(true);
    expect(
      screen.getByText(/The calcite crystal with a table, a document and a graph/),
    ).toBeTruthy();
    await user.click(picture);
    expect(await screen.findByText("“Picture next to the sign-in form” was saved.")).toBeTruthy();
    const stored = admin.serverSettings.find((s) => s.key === "signin.backdrop");
    expect(stored).toMatchObject({ value: false, version: 1 });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored).toMatchObject({ value: true, version: 2 }));
  });

  it("sends a change made while another is saving afterwards, instead of dropping it", async () => {
    const { user, admin } = await openAdmin("/admin/server/appearance", { isServerAdmin: true });
    const theme = await screen.findByRole("radiogroup", { name: "Default mode" });
    // Hold the first save on its way.
    const fake = globalThis.fetch;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (first && init?.method === "PATCH") {
        first = false;
        await held;
      }
      return fake(input, init);
    });
    try {
      await user.click(within(theme).getByRole("radio", { name: "Dark" }));
      await user.click(within(theme).getByRole("radio", { name: "Light" }));
      release();
      const stored = admin.serverSettings.find((s) => s.key === "appearance.default_theme");
      // The second change goes after the first, over the version the first one saved.
      await waitFor(() => expect(stored).toMatchObject({ value: "light", version: 2 }));
    } finally {
      vi.stubGlobal("fetch", fake);
    }
  });

  /** Holds the first PATCH until `release` is called; restore with `vi.stubGlobal("fetch", fake)`. */
  function holdFirstPatch() {
    const fake = globalThis.fetch;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (first && init?.method === "PATCH") {
        first = false;
        await held;
      }
      return fake(input, init);
    });
    return { fake, release: () => release() };
  }

  it("drops a waiting change of a setting whose save failed, and sends no second save", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
    });
    const theme = await screen.findByRole("radiogroup", { name: "Default mode" });
    const { fake, release } = holdFirstPatch();
    try {
      await user.click(within(theme).getByRole("radio", { name: "Dark" }));
      await user.click(within(theme).getByRole("radio", { name: "Light" }));
      server.failNext("/api/admin/settings/appearance.default_theme", 503, "busy", "PATCH");
      release();
      expect(await screen.findByText(/server is busy/)).toBeTruthy();
      const stored = admin.serverSettings.find((s) => s.key === "appearance.default_theme");
      expect(stored).toMatchObject({ value: "system", version: 0 });
      expect(sent(server, "PATCH")).toHaveLength(1);
    } finally {
      vi.stubGlobal("fetch", fake);
    }
  });

  it("drops a waiting change when its setting's save ends in the conflict dialog", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
    });
    const theme = await screen.findByRole("radiogroup", { name: "Default mode" });
    const stored = admin.serverSettings.find((s) => s.key === "appearance.default_theme");
    if (stored === undefined) {
      throw new Error("fixture setting missing");
    }
    const { fake, release } = holdFirstPatch();
    try {
      await user.click(within(theme).getByRole("radio", { name: "Dark" }));
      await user.click(within(theme).getByRole("radio", { name: "Light" }));
      // Someone else saves first.
      Object.assign(stored, { value: "contrast", version: 4, source: "database" });
      release();
      expect(await screen.findByRole("dialog")).toBeTruthy();
      // Only the first save was sent; the waiting one did not go over the stored value.
      expect(sent(server, "PATCH")).toHaveLength(1);
      expect(stored).toMatchObject({ value: "contrast", version: 4 });
    } finally {
      vi.stubGlobal("fetch", fake);
    }
  });

  it("applies a changed default theme to the open app, and takes it back with undo", async () => {
    const { user } = await openAdmin("/admin/server/appearance", { isServerAdmin: true });
    const theme = await screen.findByRole("radiogroup", { name: "Default mode" });
    await user.click(within(theme).getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("system"));
  });

  it("says a personal theme wins over the default, and keeps it", async () => {
    const { user, server } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
      setupServer: (fake) => {
        fake.state.preferences.theme = "light";
      },
    });
    const theme = await screen.findByRole("radiogroup", { name: "Default mode" });
    const note = await screen.findByText(/You use your own theme/);
    expect(within(note).getByRole("link", { name: "Profile" }).getAttribute("href")).toBe(
      "/account/profile",
    );
    await user.click(within(theme).getByRole("radio", { name: "Dark" }));
    await screen.findByText("“Default mode” was saved.");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(server.state.preferences.theme).toBe("light");
  });

  it("saves a number on Enter once, and shows a rejected value at the field", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/datasources", {
      isServerAdmin: true,
    });
    await screen.findByRole("heading", { level: 1, name: "Data sources and targets" });
    const field = within(await row("datasources.max_rows")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    await user.clear(field);
    await user.type(field, "5000{Enter}");
    await waitFor(() =>
      expect(admin.serverSettings.find((s) => s.key === "datasources.max_rows")?.value).toBe(5000),
    );
    await user.tab();
    expect(sent(server, "PATCH")).toEqual(["/api/admin/settings/datasources.max_rows"]);
    await user.clear(field);
    await user.type(field, "0{Enter}");
    expect(
      await screen.findByText("The server did not accept this value. Check it and try again."),
    ).toBeTruthy();
  });

  it("does not save on the Enter that confirms an input method's candidate", async () => {
    const { user, server } = await openAdmin("/admin/server/datasources", { isServerAdmin: true });
    await screen.findByRole("heading", { level: 1, name: "Data sources and targets" });
    const field = within(await row("datasources.max_rows")).getByRole("textbox");
    await user.clear(field);
    await user.type(field, "7");
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(sent(server, "PATCH")).toEqual([]);
  });

  it("refuses a custom accent without enough contrast before sending it", async () => {
    const { user, server } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
      setup: (admin) => {
        admin.serverSettings.push({
          ...structuredClone(admin.serverSettings[2]),
          key: "appearance.accent",
          value: "copper",
          default: "copper",
        } as (typeof admin.serverSettings)[number]);
      },
    });
    await user.click(await screen.findByRole("radio", { name: "Custom…" }));
    const dialog = await screen.findByRole("dialog", { name: "Custom accent color" });
    const hex = within(dialog).getByRole("textbox", { name: "Color code" });
    await user.clear(hex);
    await user.type(hex, "#ffd400");
    expect(within(dialog).getByText(/Too little contrast/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Use color" }));
    expect(sent(server, "PATCH")).toEqual([]);
    await user.clear(hex);
    await user.type(hex, "#2563eb");
    await user.click(within(dialog).getByRole("button", { name: "Use color" }));
    await waitFor(() =>
      expect(sent(server, "PATCH")).toEqual(["/api/admin/settings/appearance.accent"]),
    );
  });
});

describe("organization settings", () => {
  it("chooses the default time range with the picker, with undo", async () => {
    const { user, admin } = await openAdmin("/admin/org/general");
    const picker = await screen.findByRole("button", { name: "Default time range: Last 6 hours" });
    await user.click(picker);
    const dialog = await screen.findByRole("dialog", { name: "Time range" });
    await user.click(within(dialog).getByRole("button", { name: "Last 24 hours" }));
    expect(await screen.findByText("“Default time range” was saved.")).toBeTruthy();
    expect(admin.orgSettings[0]).toMatchObject({ value: { from: "now-24h", to: "now" } });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(admin.orgSettings[0]).toMatchObject({
        value: { from: "now-6h", to: "now" },
        version: 2,
      }),
    );
  });

  it("names the setting and both values in the conflict dialog", async () => {
    const { user, admin } = await openAdmin("/admin/org/general");
    const picker = await screen.findByRole("button", { name: "Default time range: Last 6 hours" });
    Object.assign(admin.orgSettings[0] ?? {}, {
      value: { from: "now-30d", to: "now" },
      version: 2,
    });
    await user.click(picker);
    const ranges = await screen.findByRole("dialog", { name: "Time range" });
    await user.click(within(ranges).getByRole("button", { name: "Last 2 days" }));
    const dialog = await screen.findByRole("dialog", { name: "Changed in the meantime" });
    expect(within(dialog).getByText("Last 30 days")).toBeTruthy();
    expect(within(dialog).getByText("Last 2 days")).toBeTruthy();
  });

  it("names the owners and admins a password sign-in off would shut out, before saving it", async () => {
    const path = "/api/orgs/o1/settings/signin.local_password";
    const { user, admin, server } = await openAdmin("/admin/org/general", {
      setup: (state) => {
        state.orgSettings.push({
          key: "signin.local_password",
          scope: "org",
          value: "inherit",
          default: "inherit",
          source: "default",
          editable: true,
          version: 0,
          description: "Password sign-in in this organization",
          updatedAt: null,
          updatedBy: null,
        });
        state.passwordOnly = [
          { userId: "u2", name: "Grace Hopper", email: "grace@example.com", role: "admin" },
        ];
      },
    });
    const local = within(await row("org.signin.local_password"));
    await pickOption(user, local.getByRole("combobox"), "off");
    let dialog = await screen.findByRole("dialog", { name: "Turn password sign-in off?" });
    expect(within(dialog).getByText("Grace Hopper (grace@example.com)")).toBeTruthy();
    expect(within(dialog).getByText(/a server admin puts it back/)).toBeTruthy();
    // Called off: nothing is sent and no error shows.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(server, "PATCH").filter((p) => p === path)).toHaveLength(0);
    // Confirmed: the change goes through.
    await pickOption(user, local.getByRole("combobox"), "off");
    dialog = await screen.findByRole("dialog", { name: "Turn password sign-in off?" });
    await user.click(within(dialog).getByRole("button", { name: "Turn off anyway" }));
    await waitFor(() => expect(sent(server, "PATCH").filter((p) => p === path)).toHaveLength(1));
    await waitFor(() =>
      expect(admin.orgSettings.find((s) => s.key === "signin.local_password")?.value).toBe("off"),
    );
  });

  it("counts the owners and admins it would shut out for an admin who may not read the members", async () => {
    const { user } = await openAdmin("/admin/org/general", {
      permissions: ["settings:read", "settings:write"],
      setup: (state) => {
        state.orgSettings.push({
          key: "signin.local_password",
          scope: "org",
          value: "inherit",
          default: "inherit",
          source: "default",
          editable: true,
          version: 0,
          description: "Password sign-in in this organization",
          updatedAt: null,
          updatedBy: null,
        });
        state.passwordOnly = [
          { userId: "u2", name: "Grace Hopper", email: "grace@example.com", role: "admin" },
          { userId: "u3", name: "Ada Lovelace", email: "ada@example.com", role: "owner" },
        ];
      },
    });
    const local = within(await row("org.signin.local_password"));
    await pickOption(user, local.getByRole("combobox"), "off");
    const dialog = await screen.findByRole("dialog", { name: "Turn password sign-in off?" });
    expect(
      within(dialog).getByText(/directory that leads into this organization: 2\./),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Grace Hopper/)).toBeNull();
  });

  it("shows settings read-only without settings:write", async () => {
    await openAdmin("/admin/org/general", { permissions: ["settings:read"] });
    await screen.findByRole("heading", { level: 1, name: "General" });
    const range = within(await row("org.dashboards.default_time_range"));
    expect(range.getByText("read only")).toBeTruthy();
    expect(range.getByText("Last 6 hours")).toBeTruthy();
    expect(range.queryByRole("button")).toBeNull();
  });
});

describe("export and import", () => {
  it("imports a file after showing its changes, and undoes the import", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/transfer", {
      isServerAdmin: true,
    });
    await screen.findByRole("heading", { level: 1, name: "Export and import" });
    const file = new File(
      [
        JSON.stringify({
          format: "kalzit.settings",
          formatVersion: 1,
          scope: "server",
          settings: {
            "datasources.max_rows": 500,
            "appearance.default_theme": "system",
            "audit.retention_days": 9,
          },
        }),
      ],
      "settings.json",
      { type: "application/json" },
    );
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) {
      throw new Error("no file input");
    }
    await user.upload(input, file);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Will change")).toBeTruthy();
    expect(within(table).getByText("Unchanged")).toBeTruthy();
    expect(within(table).getByText("Locked")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Apply 1 changes" }));
    expect(await screen.findByText("1 settings were imported.")).toBeTruthy();
    const rows = admin.serverSettings.find((s) => s.key === "datasources.max_rows");
    expect(rows).toMatchObject({ value: 500, version: 1 });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    // The setting had no value of its own, so undo resets it instead of storing the default;
    // the version keeps counting.
    await waitFor(() =>
      expect(rows).toMatchObject({ value: 100000, version: 2, source: "default" }),
    );
    const batches = server.calls.filter((call) => call.path === "/api/admin/settings/batch");
    expect(batches.at(-1)?.body).toEqual({
      changes: [{ key: "datasources.max_rows", reset: true, version: 1 }],
    });
  });

  it("undoes a logo upload and a removal", async () => {
    const { user, server } = await openAdmin("/admin/server/appearance", { isServerAdmin: true });
    const input = await waitFor(() => {
      const element = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (element === null) {
        throw new Error("no file input");
      }
      return element;
    });
    await user.upload(
      input,
      new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" }),
    );
    expect(await screen.findByText("The logo was saved.")).toBeTruthy();
    expect(server.state.branding.logo).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("The change to the logo was undone.")).toBeTruthy();
    expect(server.state.branding.logo).toBeNull();
    expect(sent(server, "POST")).toContain("/api/admin/branding/logo/restore");
  });

  it("refuses a file that is not JSON", async () => {
    const { user } = await openAdmin("/admin/server/transfer", { isServerAdmin: true });
    await screen.findByRole("heading", { level: 1, name: "Export and import" });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    await user.upload(
      input as HTMLInputElement,
      new File(["nope"], "x.json", { type: "application/json" }),
    );
    expect(await screen.findByText("The file is not valid JSON.")).toBeTruthy();
  });
});

describe("accent contrast", () => {
  it("matches the server's rules for the shared cases", () => {
    // server/src/appearance.rs, CASES: color, passes, dark label.
    const cases: [string, boolean, boolean][] = [
      ["#2563eb", true, false],
      ["#0f766e", true, false],
      ["#1e3a8a", false, false],
      ["#7c3aed", false, false],
      ["#e5534b", true, true],
      ["#ffffff", false, true],
      ["#000000", false, false],
      ["#808080", true, true],
      ["#ffd400", false, true],
    ];
    for (const [hex, passes, dark] of cases) {
      const check = checkAccent(hex);
      expect(check?.passes, hex).toBe(passes);
      expect(check?.darkLabel, hex).toBe(dark);
    }
    expect(checkAccent("red")).toBeNull();
  });
});

/** The bodies sent to `path`, oldest first. */
function bodies(server: { calls: { path: string; body: unknown }[] }, path: string): unknown[] {
  return server.calls.filter((call) => call.path === path).map((call) => call.body);
}

describe("numbers in settings", () => {
  it("reads numbers as the language writes them, with or without group separators", () => {
    expect(numberText("en", 10_000)).toBe("10,000");
    expect(numberText("de", 10_000)).toBe("10.000");
    expect(parseNumber("en", "1,500")).toBe(1500);
    expect(parseNumber("de", "1.500")).toBe(1500);
    expect(parseNumber("en", " 1,234,567 ")).toBe(1_234_567);
    expect(parseNumber("de", "1.234.567")).toBe(1_234_567);
    expect(parseNumber("en", "2500")).toBe(2500);
    expect(parseNumber("de", "0,5")).toBe(0.5);
    expect(parseNumber("en", "0.125")).toBe(0.125);
    expect(parseNumber("en", "1,500.25")).toBe(1500.25);
    expect(parseNumber("de", "-1.500")).toBe(-1500);
    expect(parseNumber("en", "-3")).toBe(-3);
    expect(parseNumber("en", "")).toBeUndefined();
    expect(parseNumber("en", "   ")).toBeUndefined();
    expect(parseNumber("en", "12abc")).toBeUndefined();
  });

  it("takes a group separator only between groups of three digits", () => {
    // The other language's decimal separator is no group: no number ten times too large.
    expect(parseNumber("de", "1.5")).toBeUndefined();
    expect(parseNumber("en", "1,5")).toBeUndefined();
    expect(parseNumber("en", "1,2,3")).toBeUndefined();
    expect(parseNumber("de", "1.2.3")).toBeUndefined();
    expect(parseNumber("en", "10,00")).toBeUndefined();
    expect(parseNumber("en", "1234,567")).toBeUndefined();
    expect(parseNumber("en", ",500")).toBeUndefined();
    expect(parseNumber("en", "1,500,")).toBeUndefined();
    expect(parseNumber("en", "2 000")).toBeUndefined();
    // One to three digits and a decimal part of exactly three read as the other language's
    // grouping: refused rather than taken as 10.
    expect(parseNumber("en", "10.000")).toBeUndefined();
    expect(parseNumber("de", "10,000")).toBeUndefined();
    expect(parseNumber("en", "1.250")).toBeUndefined();
    // A first group of 0 is no group: "0,125" is not 125, a value a thousand times too large.
    expect(parseNumber("en", "0,125")).toBeUndefined();
    expect(parseNumber("de", "0.125")).toBeUndefined();
    expect(parseNumber("en", "00,125")).toBeUndefined();
    expect(parseNumber("en", "0,125,000")).toBeUndefined();
    expect(parseNumber("de", "0,125")).toBe(0.125);
    expect(parseNumber("en", "0.125")).toBe(0.125);
  });

  it("takes no fractions for whole numbers and stays within safe integers", () => {
    expect(parseNumber("en", "1,500", true)).toBe(1500);
    expect(parseNumber("de", "-20", true)).toBe(-20);
    expect(parseNumber("en", "1.5", true)).toBeUndefined();
    expect(parseNumber("de", "1,5", true)).toBeUndefined();
    expect(parseNumber("en", "10.0", true)).toBeUndefined();
    expect(parseNumber("en", "10.000", true)).toBeUndefined();
    expect(parseNumber("de", "10,000", true)).toBeUndefined();
    expect(parseNumber("en", "99999999999999999999", true)).toBeUndefined();
    expect(parseNumber("en", "9,007,199,254,740,991", true)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("leaves a value it shows alone, also one that would not read back as typed", async () => {
    const { user, server } = await openAdmin("/admin/server/graph", {
      isServerAdmin: true,
      setup: (state) => {
        const size = state.serverSettings.find((s) => s.key === "graph.max_exploration_bytes");
        if (size !== undefined) size.value = 1_234_000;
      },
    });
    const size = within(await row("graph.max_exploration_bytes"));
    const field = size.getByRole("textbox") as HTMLInputElement;
    // 1,234,000 bytes are "1.234" MB, which reads like a thousands group when typed.
    expect(field.value).toBe("1.234");
    await user.click(field);
    await user.tab();
    await user.click(field);
    await user.keyboard("{Enter}");
    expect(size.queryByText("Enter a number.")).toBeNull();
    expect(
      sent(server, "PATCH").filter((p) => p.endsWith("/graph.max_exploration_bytes")),
    ).toHaveLength(0);
    expect(field.value).toBe("1.234");
  });

  it("shows a value again in a new language and neither saves nor misreads it", async () => {
    const { user, server } = await openAdmin("/admin/server/graph", {
      isServerAdmin: true,
      setup: (state) => {
        const size = state.serverSettings.find((s) => s.key === "graph.max_exploration_bytes");
        if (size !== undefined) size.value = 125_000;
      },
    });
    const field = within(await row("graph.max_exploration_bytes")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    expect(field.value).toBe("0.125");
    try {
      act(() => setLanguage("de"));
      await waitFor(() => expect(field.value).toBe("0,125"));
      await user.click(field);
      await user.tab();
      expect(
        sent(server, "PATCH").filter((p) => p.endsWith("/graph.max_exploration_bytes")),
      ).toHaveLength(0);
      // A German "0.125" typed by hand is no 125 MB either.
      await user.clear(field);
      await user.type(field, "0.125{Enter}");
      expect(
        sent(server, "PATCH").filter((p) => p.endsWith("/graph.max_exploration_bytes")),
      ).toHaveLength(0);
    } finally {
      act(() => setLanguage("en"));
    }
  });

  it("refuses a fraction or a foreign separator in a whole number and sends nothing", async () => {
    const { user, server } = await openAdmin("/admin/server/graph", { isServerAdmin: true });
    const chars = within(await row("graph.max_note_chars"));
    const field = chars.getByRole("textbox") as HTMLInputElement;
    for (const typed of ["1.5", "2,000.5", "1,2,3", "abc", "  "]) {
      await user.clear(field);
      await user.type(field, `${typed}{Enter}`);
      expect(await chars.findByText("Enter a number."), typed).toBeTruthy();
    }
    expect(sent(server, "PATCH").filter((p) => p.endsWith("/graph.max_note_chars"))).toHaveLength(
      0,
    );
  });

  it("sends what the server checks: a negative or too large whole number goes to it as a number", async () => {
    const { user, server } = await openAdmin("/admin/server/graph", { isServerAdmin: true });
    const field = within(await row("graph.max_note_chars")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    await user.clear(field);
    await user.type(field, "-5{Enter}");
    await waitFor(() =>
      expect(bodies(server, "/api/admin/settings/graph.max_note_chars")).toContainEqual(
        expect.objectContaining({ value: -5 }),
      ),
    );
    await user.clear(field);
    await user.type(field, "1,000,000,000{Enter}");
    await waitFor(() =>
      expect(bodies(server, "/api/admin/settings/graph.max_note_chars")).toContainEqual(
        expect.objectContaining({ value: 1_000_000_000 }),
      ),
    );
  });

  it("sends an organization's own value by the setting's type while it inherits", async () => {
    const inheriting = (key: string, integer: boolean) => ({
      key,
      scope: "org" as const,
      value: "inherit",
      default: "inherit",
      source: "default" as const,
      editable: true,
      integer,
      version: 0,
      description: `The setting ${key}`,
      updatedAt: null,
      updatedBy: null,
    });
    const { user, admin } = await openAdmin("/admin/org/graph", {
      setup: (state) => {
        state.orgSettings.push(inheriting("graph.max_notes", true));
        state.orgSettings.push(inheriting("graph.max_note_chars", true));
      },
    });
    const notes = within(await row("org.graph.max_notes"));
    const field = notes.getByRole("textbox") as HTMLInputElement;
    expect(field.value).toBe("inherit");
    await user.clear(field);
    await user.type(field, "0123{Enter}");
    await waitFor(() =>
      expect(admin.orgSettings.find((s) => s.key === "graph.max_notes")?.value).toBe(123),
    );
    // A fraction is refused for a whole number, also while it inherits.
    const chars = within(await row("org.graph.max_note_chars"));
    const charsField = chars.getByRole("textbox") as HTMLInputElement;
    await user.clear(charsField);
    await user.type(charsField, "1.5{Enter}");
    expect(await chars.findByText("Enter a number.")).toBeTruthy();
    // "inherit" takes the server's value again.
    await user.clear(field);
    await user.type(field, "inherit{Enter}");
    await waitFor(() =>
      expect(admin.orgSettings.find((s) => s.key === "graph.max_notes")?.value).toBe("inherit"),
    );
  });

  it("shows a size in megabytes and keeps it in bytes", async () => {
    const { user, admin } = await openAdmin("/admin/server/graph", { isServerAdmin: true });
    const size = within(await row("graph.max_exploration_bytes"));
    const field = size.getByRole("textbox") as HTMLInputElement;
    expect(field.value).toBe("2");
    expect(size.getByText("MB")).toBeTruthy();
    const chars = within(await row("graph.max_note_chars")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    expect(chars.value).toBe("2,000");
    await user.clear(field);
    await user.type(field, "0.5{Enter}");
    await waitFor(() =>
      expect(admin.serverSettings.find((s) => s.key === "graph.max_exploration_bytes")?.value).toBe(
        500_000,
      ),
    );
    expect(field.value).toBe("0.5");
    await user.clear(chars);
    await user.type(chars, "1,500{Enter}");
    await waitFor(() =>
      expect(admin.serverSettings.find((s) => s.key === "graph.max_note_chars")?.value).toBe(1500),
    );
    expect(chars.value).toBe("1,500");
  });
});
