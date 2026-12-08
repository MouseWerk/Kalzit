import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installFakeServer, TEST_USER } from "../test/fakeServer";
import { stubMatchMedia } from "../test/matchMedia";
import { renderApp } from "../test/renderApp";

/** The shell on a narrow screen (board MobileNav): the slim top bar and the drawer. */
async function openNarrow(path = "/") {
  const layout = stubMatchMedia(false);
  installFakeServer({ signedIn: true, user: TEST_USER });
  const rendered = renderApp(path);
  await screen.findByRole("navigation", { name: "Main navigation" });
  const menuButton = screen.getByRole("button", { name: "Open navigation" });
  const drawer = document.querySelector<HTMLElement>(".shell__sidebar");
  if (drawer === null) {
    throw new Error("no drawer");
  }
  return { ...rendered, layout, menuButton, drawer };
}

describe("navigation drawer on a narrow screen", () => {
  it("starts closed: a dialog out of reach, opened from the top bar's menu button", async () => {
    const { menuButton, drawer } = await openNarrow();
    expect(menuButton.closest("main")).not.toBeNull();
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(menuButton.getAttribute("aria-haspopup")).toBe("dialog");
    expect(menuButton.getAttribute("aria-controls")).toBe(drawer.id);
    expect(drawer.getAttribute("role")).toBe("dialog");
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(drawer.getAttribute("aria-label")).toBe("Navigation");
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
    // No header landmark of its own: the drawer is a dialog here.
    expect(screen.queryByRole("banner")).toBeNull();
  });

  it("puts the account, the search and the page's title in the slim bar, New and Help not", async () => {
    const { menuButton } = await openNarrow("/explore");
    const bar = menuButton.closest<HTMLElement>(".top-bar");
    if (bar === null) throw new Error("no top bar");
    expect(within(bar).getByRole("button", { name: /Account/ })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Search" })).toBeTruthy();
    expect(within(bar).queryByRole("button", { name: "Help" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "New" })).toBeNull();
    // Only one account button in the whole shell.
    expect(screen.getAllByRole("button", { name: /Account/ })).toHaveLength(1);
  });

  it("opens with the focus on the current page and keeps the page behind out of reach", async () => {
    const { user, menuButton, drawer } = await openNarrow("/explore");
    await user.click(menuButton);
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    expect(drawer.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
    expect(document.documentElement.hasAttribute("data-drawer-open")).toBe(true);
    const nav = within(drawer).getByRole("navigation", { name: "Main navigation" });
    expect(document.activeElement).toBe(within(nav).getByRole("link", { name: "Explore" }));
    // The organization and the navigation are in it, the account is not.
    expect(drawer.querySelector(".org-switcher")).not.toBeNull();
    expect(within(drawer).queryByRole("button", { name: /Account/ })).toBeNull();
  });

  it("closes with Escape and gives the focus back to the menu button", async () => {
    const { user, menuButton, drawer } = await openNarrow();
    await user.click(menuButton);
    await user.keyboard("{Escape}");
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(menuButton);
    expect(document.documentElement.hasAttribute("data-drawer-open")).toBe(false);
  });

  it("closes with its close button and with a tap on the dimmed page", async () => {
    const { user, menuButton, drawer } = await openNarrow();
    await user.click(menuButton);
    await user.click(within(drawer).getByRole("button", { name: "Close navigation" }));
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menuButton);
    await user.click(menuButton);
    const scrim = document.querySelector<HTMLElement>(".shell__scrim");
    if (scrim === null) throw new Error("no scrim");
    await user.click(scrim);
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps Tab inside the open drawer", async () => {
    const { user, menuButton, drawer } = await openNarrow();
    await user.click(menuButton);
    const close = within(drawer).getByRole("button", { name: "Close navigation" });
    close.focus();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(close);
    await user.keyboard("{Tab}");
    expect(document.activeElement).toBe(close);
  });

  it("closes on a navigation and puts the focus on the new page", async () => {
    const { user, menuButton, drawer } = await openNarrow("/");
    await user.click(menuButton);
    const nav = within(drawer).getByRole("navigation", { name: "Main navigation" });
    await user.click(within(nav).getByRole("link", { name: "Dashboards" }));
    await waitFor(() => expect(menuButton.getAttribute("aria-expanded")).toBe("false"));
    expect(drawer.hasAttribute("inert")).toBe(true);
    await waitFor(() =>
      expect(screen.getByRole("main").contains(document.activeElement)).toBe(true),
    );
  });

  it("opens and closes with Ctrl+B", async () => {
    const { user, menuButton } = await openNarrow();
    await user.keyboard("{Control>}b{/Control}");
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{Control>}b{/Control}");
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("is closed and the column is back when the window grows past the breakpoint", async () => {
    const { user, layout, menuButton, drawer } = await openNarrow();
    await user.click(menuButton);
    const focused = document.activeElement;
    expect(drawer.contains(focused)).toBe(true);
    layout.set(true);
    // The same element becomes the column, and the focus stays on the link it was on.
    expect(screen.getByRole("banner")).toBe(drawer);
    await waitFor(() => expect(document.activeElement).toBe(focused));
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
    expect(document.documentElement.hasAttribute("data-drawer-open")).toBe(false);
    expect(screen.queryByRole("button", { name: "Open navigation" })).toBeNull();
  });

  it("holds Help in the account menu instead of the bar", async () => {
    const { user } = await openNarrow();
    await user.click(screen.getByRole("button", { name: /Account/ }));
    const menu = screen.getByRole("menu", { name: "Account" });
    const help = within(menu).getByRole("group", { name: "Help" });
    expect(within(help).getByRole("menuitem", { name: "Keyboard shortcuts" })).toBeTruthy();
  });
});
