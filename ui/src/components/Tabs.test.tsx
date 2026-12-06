import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { TabPanel, Tabs } from "./Tabs";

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
});
