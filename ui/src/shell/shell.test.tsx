import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LANGUAGE_STORAGE_KEY } from "../i18n/i18n";
import { installFakeServer, TEST_USER } from "../test/fakeServer";
import { stubMatchMedia } from "../test/matchMedia";
import { renderApp } from "../test/renderApp";
import { DARK_VARIANT_STORAGE_KEY, THEME_STORAGE_KEY } from "../theme/theme";

/** What the sign-in page may ask without a session. */
const PUBLIC_PATHS = new Set(["/api/me", "/api/setup", "/api/branding"]);

async function openShell(path = "/", user = TEST_USER, rolePermissions?: Record<string, string[]>) {
  const server = installFakeServer({
    signedIn: true,
    user,
    ...(rolePermissions === undefined ? {} : { rolePermissions }),
  });
  const rendered = renderApp(path);
  await screen.findByRole("navigation", { name: "Main navigation" });
  const menuButton = screen.getByRole("button", { name: /Account/ });
  return { ...rendered, menuButton, server };
}

describe("app shell", () => {
  it("has banner, navigation and main landmarks", async () => {
    await openShell();
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
  });

  it("marks the current page in the navigation", async () => {
    await openShell("/explore");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    await waitFor(() =>
      expect(within(nav).getByRole("link", { name: "Explore" }).getAttribute("aria-current")).toBe(
        "page",
      ),
    );
    expect(within(nav).getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBeNull();
  });

  it("shows the labels in the drawer on a narrow screen, so no link needs a tooltip", async () => {
    stubMatchMedia(false);
    await openShell();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    for (const link of within(nav).getAllByRole("link")) {
      expect(link.getAttribute("title"), link.textContent ?? "").toBeNull();
      if (link.classList.contains("nav-link") && !link.closest(".shell__pins")) {
        expect(link.querySelector(".nav-link__label")?.textContent).toBe(link.textContent);
      }
    }
  });

  it("shows no tooltips in the expanded sidebar, where every label is visible", async () => {
    await openShell();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    for (const link of within(nav).getAllByRole("link")) {
      expect(link.getAttribute("title"), link.textContent ?? "").toBeNull();
    }
  });

  it("shows the second factor an organization requires in place of its pages", async () => {
    const server = installFakeServer({ signedIn: true, user: TEST_USER });
    server.state.gates.o1 = "org_second_factor_required";
    const { user } = renderApp("/");
    const title = "This organization requires a second factor";
    expect(await screen.findByRole("heading", { level: 2, name: title })).toBeTruthy();
    expect(screen.getByText(/To work in Analytical Engines, set up a second factor/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Leave organization" }).getAttribute("href")).toBe(
      "/account/profile#organizations",
    );
    // The account's own pages stay open: setting up the second factor is one of them.
    const setUp = screen.getByRole("link", { name: "Set up now" });
    expect(setUp.getAttribute("href")).toBe("/account/security");
    await user.click(setUp);
    await waitFor(() => expect(screen.queryByRole("heading", { name: title })).toBeNull());
    // Once the organization lets the session in again, its pages come back.
    delete server.state.gates.o1;
    await user.click(
      within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("link", {
        name: "Home",
      }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("link", {
          name: "Explore",
        }),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
  });

  it("asks a member who has a second factor to confirm it in this session", async () => {
    const server = installFakeServer({ signedIn: true, user: TEST_USER });
    server.security.totp = true;
    server.state.gates.o1 = "org_second_factor_required";
    const { user } = renderApp("/");
    const title = "This organization requires a second factor";
    expect(await screen.findByRole("heading", { level: 2, name: title })).toBeTruthy();
    expect(
      await screen.findByText(/To work in Analytical Engines, confirm your second factor/),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Set up now" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirm your second factor" }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm with your second factor" });
    // The server lets the session in once it confirmed the factor.
    delete server.state.gates.o1;
    await user.type(within(dialog).getByLabelText("Six-digit code"), server.security.code);
    await waitFor(() => expect(screen.queryByRole("heading", { name: title })).toBeNull());
    expect(server.security.confirmedUntil).not.toBeNull();
  });

  it("offers the sign-in through a provider when the organization refuses passwords", async () => {
    const server = installFakeServer({ signedIn: true, user: TEST_USER });
    server.state.gates.o1 = "org_provider_sign_in_required";
    renderApp("/");
    const title = "This organization requires a sign-in through its provider";
    expect(await screen.findByRole("heading", { level: 2, name: title })).toBeTruthy();
    expect(
      screen.getByText(/Analytical Engines does not accept a sign-in with a password/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in through the provider" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Leave organization" })).toBeTruthy();
  });

  it("shows the empty states of an organization without data", async () => {
    // Empty before the first render: the app caches the data source list for a while.
    const server = installFakeServer({ signedIn: true, user: TEST_USER });
    server.areas.datasources.datasources = [];
    const { user } = renderApp("/");
    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const pages: [string, string][] = [
      ["Dashboards", "No dashboards yet"],
      ["Explore", "No data source to query"],
      ["Data sources", "No data sources yet"],
    ];
    for (const [link, emptyTitle] of pages) {
      // Entries that depend on permissions appear once those are loaded.
      await user.click(await within(nav).findByRole("link", { name: link }));
      expect(await screen.findByRole("heading", { level: 2, name: emptyTitle })).toBeTruthy();
      expect(document.title).toBe(`${link} – Kalzit`);
    }
    // The administration opens on its first section, the organization's members.
    await user.click(await within(nav).findByRole("link", { name: "Administration" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Members" })).toBeTruthy();
  });

  it("hides administration from viewers and explains it on direct access", async () => {
    await openShell("/admin", {
      ...TEST_USER,
      isServerAdmin: false,
      orgs: [{ id: "o1", name: "Org", role: "viewer" }],
    });
    expect(await screen.findByRole("heading", { name: "No access" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).queryByRole("link", { name: "Administration" })).toBeNull();
  });

  it.each([
    ["owner", true],
    ["admin", true],
    ["editor", false],
  ])("shows administration to a member with role %s: %s", async (role, shown) => {
    // On the admin page, whose body only appears once the permissions are known.
    await openShell("/admin", {
      ...TEST_USER,
      isServerAdmin: false,
      orgs: [{ id: "o1", name: "Org", role }],
    });
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    if (shown) {
      expect(
        await screen.findByRole("navigation", { name: "Administration sections" }),
      ).toBeTruthy();
      expect(within(nav).getByRole("link", { name: "Administration" })).toBeTruthy();
    } else {
      expect(await screen.findByRole("heading", { name: "No access" })).toBeTruthy();
      expect(within(nav).queryByRole("link", { name: "Administration" })).toBeNull();
    }
  });

  it("hides administration from a custom role with users:read only, as editors have", async () => {
    await openShell(
      "/admin",
      { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role: "sharer" }] },
      { sharer: ["users:read", "dashboards:share"] },
    );
    expect(await screen.findByRole("heading", { name: "No access" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).queryByRole("link", { name: "Administration" })).toBeNull();
  });

  it.each([
    // Change permissions without the matching read permission open no section.
    ["users:write", 2, "Nothing here for you yet"],
    ["settings:read", 1, "General"],
    ["roles:write", 2, "Nothing here for you yet"],
    ["audit:read", 1, "Audit log"],
  ])("shows administration for a custom role with %s", async (permission, level, heading) => {
    await openShell(
      "/admin",
      { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role: "steward" }] },
      { steward: [permission] },
    );
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(await within(nav).findByRole("link", { name: "Administration" })).toBeTruthy();
    // The first section the role may open, else a note that there is none.
    expect(await screen.findByRole("heading", { level, name: heading })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "No access" })).toBeNull();
  });

  it.each([
    ["settings:read", ["General", "Sharing", "Alerting", "Reports", "AI", "Graph"]],
    ["audit:read", ["Audit log", "Usage"]],
  ])("lists the sections a custom role with %s may open", async (permission, sections) => {
    await openShell(
      "/admin",
      { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role: "steward" }] },
      { steward: [permission] },
    );
    const list = await screen.findByRole("navigation", { name: "Administration sections" });
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(sections);
  });

  it("shows administration to a server admin who belongs to no organization", async () => {
    await openShell("/", { ...TEST_USER, isServerAdmin: true, orgs: [] });
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("link", { name: "Administration" })).toBeTruthy();
  });

  it("asks for the current organization, the first membership", async () => {
    const { server } = await openShell("/", {
      ...TEST_USER,
      orgs: [
        { id: "first", name: "First", role: "viewer" },
        { id: "second", name: "Second", role: "owner" },
      ],
    });
    await waitFor(() => expect(server.calls.map((call) => call.path)).toContain("/api/orgs/first"));
    expect(server.calls.map((call) => call.path)).not.toContain("/api/orgs/second");
  });

  it("moves focus to the content with the skip link", async () => {
    const { user } = await openShell();
    await user.click(screen.getByRole("button", { name: "Skip to content" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("switches between navigation and content with F6", async () => {
    const { user } = await openShell("/dashboards");
    await user.keyboard("{F6}");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(document.activeElement).toBe(within(nav).getByRole("link", { name: "Dashboards" }));
    await user.keyboard("{F6}");
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });
});

describe("user menu", () => {
  it("opens from the keyboard, moves with arrows and returns focus on Escape", async () => {
    const { user, menuButton } = await openShell();
    menuButton.focus();
    await user.keyboard("{Enter}");

    const menu = screen.getByRole("menu", { name: "Account" });
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    const items = Array.from(menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]'));
    // Four modes, two languages, the account, two sign-outs; the variants are only in the settings.
    expect(items).toHaveLength(9);
    expect(within(menu).queryByRole("group", { name: "Light variant" })).toBeNull();
    expect(within(menu).queryByRole("group", { name: "Dark variant" })).toBeNull();
    expect(document.activeElement).toBe(items[0]);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[1]);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(items.at(-1));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(
      within(menu).getByRole("menuitem", { name: "Sign out and forget this browser" }),
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton);
  });

  it("opens the own account from the menu, by keyboard", async () => {
    const { user, menuButton, location } = await openShell();
    menuButton.focus();
    await user.keyboard("{ArrowUp}");
    const menu = screen.getByRole("menu", { name: "Account" });
    // Third to last, right before the two ways to sign out.
    await user.keyboard("{ArrowUp}{ArrowUp}");
    const account = within(menu).getByRole("menuitem", { name: "Your account" });
    expect(document.activeElement).toBe(account);
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Profile and language" }),
    ).toBeTruthy();
    expect(location().pathname).toBe("/account/profile");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton);
  });

  it("opens on the last item with ArrowUp", async () => {
    const { user, menuButton } = await openShell();
    menuButton.focus();
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Sign out and forget this browser" }),
    );
  });

  it("closes when clicking elsewhere without stealing focus back", async () => {
    const { user, menuButton } = await openShell();
    await user.click(menuButton);
    expect(screen.getByRole("menu")).toBeTruthy();
    await user.click(screen.getByRole("heading", { level: 1 }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).not.toBe(menuButton);
  });

  it("applies and remembers the theme", async () => {
    const { user, menuButton } = await openShell();
    await user.click(menuButton);
    const modes = () => within(screen.getByRole("group", { name: "Theme" }));
    const dark = modes().getByRole("menuitemradio", { name: "Dark" });
    expect(dark.getAttribute("aria-checked")).toBe("false");
    expect(
      modes().getByRole("menuitemradio", { name: "System" }).getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(dark);

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.activeElement).toBe(menuButton);
    await user.click(menuButton);
    expect(modes().getByRole("menuitemradio", { name: "Dark" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("applies and remembers a dark variant apart from the mode, in the account settings", async () => {
    const { user, menuButton, server } = await openShell();
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Your account" }));
    const section = await screen.findByRole("region", { name: "Preferences" });
    const variants = within(await within(section).findByRole("group", { name: /^Dark variant/ }));
    expect(variants.getByRole("radio", { name: /^Dark/ })).toHaveProperty("checked", true);
    await user.click(variants.getByRole("radio", { name: /^Night/ }));

    expect(document.documentElement.dataset.dark).toBe("night");
    expect(document.documentElement.dataset.theme).toBe("system");
    expect(window.localStorage.getItem(DARK_VARIANT_STORAGE_KEY)).toBe("night");
    await waitFor(() => expect(server.state.preferences.themeDark).toBe("night"));
    expect(server.state.preferences.theme).toBeNull();
  });

  it("switches the language everywhere and remembers it", async () => {
    const { user, menuButton } = await openShell();
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitemradio", { name: "Deutsch" }));

    expect(await screen.findByRole("navigation", { name: "Hauptnavigation" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Datenquellen" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("de");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("de");
  });

  it("signs out and shows the sign-in page", async () => {
    const { user, menuButton, location } = await openShell("/dashboards");
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(location().pathname).toBe("/login");
  });

  it("sends no request that needs the ended session after signing out", async () => {
    const { user, menuButton, server } = await openShell("/");
    await screen.findByRole("heading", { level: 1 });
    // The sign-in page waits for its answer, while the shell is still on screen and changes.
    const release = server.holdNext("/api/me");
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.path.startsWith("/api/auth/logout"))).toBe(true),
    );
    await user.keyboard("{Control>}b{/Control}");
    release();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    const logoutAt = server.calls.findIndex((call) => call.path.startsWith("/api/auth/logout"));
    expect(logoutAt).toBeGreaterThanOrEqual(0);
    // The sign-in page asks who is signed in and how to sign in; nothing else may follow.
    const after = server.calls
      .slice(logoutAt + 1)
      .map((call) => call.path)
      .filter((path) => !PUBLIC_PATHS.has(path) && !path.startsWith("/api/auth/"));
    expect(after).toEqual([]);
  });

  it("goes to sign in when the session had already ended, without bringing the page back", async () => {
    const { user, menuButton, server, location } = await openShell("/dashboards");
    // The session ended elsewhere: the server refuses the sign-out and no longer knows the user.
    server.failNext("/api/auth/logout", 401, "unauthenticated");
    server.failNext("/api/me", 401, "unauthenticated");
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(location().pathname).toBe("/login");
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });

  it("signs out and forgets this browser on request", async () => {
    const { user, menuButton, server, location } = await openShell("/dashboards");
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Sign out and forget this browser" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(location().pathname).toBe("/login");
    const signOuts = server.calls.filter((call) => call.path.startsWith("/api/auth/logout"));
    expect(signOuts.map((call) => call.path)).toEqual(["/api/auth/logout?forgetBrowser=true"]);
  });

  it("shows who is signed in at the top of the menu", async () => {
    const { user, menuButton } = await openShell();
    await user.click(menuButton);
    const menu = screen.getByRole("menu", { name: "Account" });
    expect(within(menu).getByText(TEST_USER.name)).toBeTruthy();
    expect(within(menu).getByText(TEST_USER.email)).toBeTruthy();
  });

  it("reports a failed sign-out next to the menu and clears it on the next attempt", async () => {
    const { user, menuButton, server } = await openShell();
    server.failNext("/api/auth/logout", 500, "internal");
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));

    const message = await screen.findByText(/Something went wrong on the server/);
    const alert = message.closest('[role="alert"]');
    expect(alert).toBeTruthy();
    // Outside the anchor that holds the button, so it cannot push the button onto a new row.
    expect(alert?.closest(".menu-anchor")).toBeNull();

    await user.click(menuButton);
    expect(screen.queryByText(/Something went wrong on the server/)).toBeNull();
  });
});
