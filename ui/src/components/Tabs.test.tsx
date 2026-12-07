import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { revealInRow, TabPanel, Tabs } from "./Tabs";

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
});
