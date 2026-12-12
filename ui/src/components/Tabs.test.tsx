import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { revealInRow, TabLinks, TabPanel, Tabs } from "./Tabs";

const TABS = [
  { key: "one", label: "One" },
  { key: "two", label: "Two" },
  { key: "three", label: "Three" },
] as const;

type Key = (typeof TABS)[number]["key"];

function Harness() {
  const [value, setValue] = useState<Key>("one");
  return (
    <>
      <Tabs label="Parts" idBase="parts" tabs={TABS} value={value} onChange={setValue} />
      <TabPanel idBase="parts" value={value}>
        <p>Panel {value}</p>
      </TabPanel>
    </>
  );
}

/** Tabs that are pages. */
function Nav() {
  return (
    <TabLinks
      label="Bereiche"
      items={[
        { key: "rules", label: "Regeln", to: "/rules", count: 4 },
        { key: "runs", label: "Läufe", to: "/reports/$id/runs", params: { id: "r1" } },
      ]}
    />
  );
}

/** `Nav` in a memory router at `/rules`. */
function renderTabLinks() {
  const root = createRootRoute({ component: Outlet });
  const pages = ["/rules", "/reports/$id/runs"].map((path) =>
    createRoute({ getParentRoute: () => root, path, component: Nav }),
  );
  const router = createRouter({
    routeTree: root.addChildren(pages),
    history: createMemoryHistory({ initialEntries: ["/rules"] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

/** Small tabs with counts and one that cannot be chosen. */
function Counted() {
  const [value, setValue] = useState<"a" | "b" | "c">("a");
  return (
    <Tabs
      label="Ergebnis"
      idBase="result"
      size="small"
      tabs={[
        { key: "a", label: "Tabelle", count: 12 },
        { key: "b", label: "Graph", disabled: true },
        { key: "c", label: "Fehler", count: 0 },
      ]}
      value={value}
      onChange={setValue}
    />
  );
}

describe("Tabs", () => {
  it("names the tab set and marks the chosen tab, tied to its panel", () => {
    render(<Harness />);
    expect(screen.getByRole("tablist", { name: "Parts" })).toBeTruthy();
    const one = screen.getByRole("tab", { name: "One" });
    expect(one.getAttribute("aria-selected")).toBe("true");
    expect(one.getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("tab", { name: "Two" }).getAttribute("tabindex")).toBe("-1");
    const panel = screen.getByRole("tabpanel", { name: "One" });
    expect(panel.getAttribute("aria-labelledby")).toBe(one.id);
    expect(one.getAttribute("aria-controls")).toBe(panel.id);
  });

  it("chooses a tab on a click", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Panel two")).toBeTruthy();
  });

  it("moves with the arrow keys, Home and End, and focuses the chosen tab", () => {
    render(<Harness />);
    const list = screen.getByRole("tablist");
    fireEvent.keyDown(list, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Three" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Three" }));
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "One" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list, { key: "End" });
    expect(screen.getByText("Panel three")).toBeTruthy();
    fireEvent.keyDown(list, { key: "Home" });
    expect(screen.getByText("Panel one")).toBeTruthy();
  });

  it("scrolls a row that scrolls sideways to show a tab whole, and leaves a row that fits", () => {
    const row = (scrollWidth: number) => {
      const list = document.createElement("div");
      Object.defineProperty(list, "scrollWidth", { value: scrollWidth });
      Object.defineProperty(list, "clientWidth", { value: 300 });
      list.getBoundingClientRect = () => new DOMRect(0, 0, 300, 32);
      return list;
    };
    const tab = (left: number, width: number) => {
      const element = document.createElement("button");
      element.getBoundingClientRect = () => new DOMRect(left, 0, width, 32);
      return element;
    };
    // A tab past the right edge: the row moves left by what is cut.
    const narrow = row(600);
    revealInRow(narrow, tab(280, 80));
    expect(narrow.scrollLeft).toBe(60);
    // A tab before the left edge: the row moves back by what is cut.
    revealInRow(narrow, tab(-20, 80));
    expect(narrow.scrollLeft).toBe(40);
    // A tab in view stays where it is.
    revealInRow(narrow, tab(100, 80));
    expect(narrow.scrollLeft).toBe(40);
    // A row that fits never scrolls.
    const wide = row(300);
    revealInRow(wide, tab(280, 80));
    expect(wide.scrollLeft).toBe(0);
  });

  it("draws pages as a named navigation of links, the current one marked", async () => {
    const user = userEvent.setup();
    const router = renderTabLinks();
    const nav = await screen.findByRole("navigation", { name: "Bereiche" });
    expect(nav.className).toBe("tabs");
    const rules = within(nav).getByRole("link", { name: "Regeln 4" });
    expect(rules.getAttribute("aria-current")).toBe("page");
    const runs = within(nav).getByRole("link", { name: "Läufe" });
    expect(runs.getAttribute("href")).toBe("/reports/r1/runs");
    expect(runs.getAttribute("aria-current")).toBeNull();
    await user.click(runs);
    await waitFor(() => expect(router.state.location.pathname).toBe("/reports/r1/runs"));
    const now = await screen.findByRole("link", { name: "Läufe" });
    await waitFor(() => expect(now.getAttribute("aria-current")).toBe("page"));
  });

  it("passes over a tab that cannot be chosen, shows counts, and has a small size", () => {
    render(<Counted />);
    const list = screen.getByRole("tablist", { name: "Ergebnis" });
    expect(list.className).toBe("tabs tabs--small");
    const table = screen.getByRole("tab", { name: "Tabelle 12" });
    expect(table.querySelector(".tabs__count")?.textContent).toBe("12");
    expect((screen.getByRole("tab", { name: "Graph" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Fehler 0" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.keyDown(list, { key: "ArrowLeft" });
    expect(table.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list, { key: "End" });
    expect(screen.getByRole("tab", { name: "Fehler 0" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });
});
