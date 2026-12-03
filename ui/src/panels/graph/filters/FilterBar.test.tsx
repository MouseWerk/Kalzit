import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import { setLanguage } from "../../../i18n/i18n";
import { buildGraphModel } from "../model";
import { evaluateFilters, filterCatalog } from "./evaluate";
import { FilterBar } from "./FilterBar";
import { DEFAULT_LIMITS, EMPTY_FILTERS, type FilterLimits, type GraphFilterSet } from "./model";

const SHOP: GraphSet = {
  nodes: [
    { id: "p1", labels: ["Product"], properties: { price: 25, region: "Nord" } },
    { id: "p2", labels: ["Product"], properties: { price: 200, region: "West" } },
    { id: "p3", labels: ["Product"], properties: { price: 90, region: "Nord" } },
    { id: "o1", labels: ["Order"], properties: { at: "2026-03-01" } },
  ],
  edges: [
    { id: "e1", type: "CONTAINS", from: "o1", to: "p1", properties: {} },
    { id: "e2", type: "CONTAINS", from: "o1", to: "p2", properties: {} },
  ],
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
};

const model = buildGraphModel([SHOP], { nodeLimit: 100, caption: "" });
const catalog = filterCatalog(model);

function Harness({
  start = EMPTY_FILTERS,
  limits = DEFAULT_LIMITS,
  onChange,
  announce = () => undefined,
}: {
  start?: GraphFilterSet;
  limits?: FilterLimits;
  onChange?: (next: GraphFilterSet, step?: string) => void;
  announce?: (text: string) => void;
}) {
  const [set, setSet] = useState(start);
  return (
    <main>
      <FilterBar
        model={model}
        catalog={catalog}
        set={set}
        outcome={evaluateFilters(model, set)}
        limits={limits}
        onChange={(next, step) => {
          setSet(next);
          onChange?.(next, step);
        }}
        announce={announce}
        focusSignal={0}
        help={null}
      />
    </main>
  );
}

const PRICE: GraphFilterSet = {
  mode: "dim",
  filters: [
    {
      id: "f1",
      target: { kind: "node", label: "Product" },
      property: "price",
      keepMissing: true,
      condition: { kind: "range", min: 20, max: 100 },
    },
  ],
};

describe("filter bar", () => {
  it("offers properties to start with and adds a filter from the list", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(screen.getByText("No filter yet. Start with a property:")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add a filter" }));
    const list = screen.getByRole("dialog", { name: "Add a filter" });
    // The properties grouped by label, with their kind.
    expect(within(list).getByRole("region", { name: "Product" })).toBeTruthy();
    expect(within(list).getByText("Number · 25 to 200")).toBeTruthy();
    await user.type(within(list).getByRole("searchbox"), "pri");
    await user.click(within(list).getByRole("button", { name: /price/ }));
    expect(onChange).toHaveBeenLastCalledWith(
      {
        mode: "dim",
        filters: [
          {
            id: "f1",
            target: { kind: "node", label: "Product" },
            property: "price",
            keepMissing: true,
            condition: { kind: "range" },
          },
        ],
      },
      "Filter added: Product · price",
    );
    // Its card opens with the histogram's ends.
    expect(screen.getByRole("dialog", { name: "Filter Product · price" })).toBeTruthy();
    expect(screen.getByLabelText("From")).toBeTruthy();
  });

  it("shows a chip with its range and count, and the count of what matches", () => {
    render(<Harness start={PRICE} />);
    expect(screen.getByText("Product · price: 20 to 100")).toBeTruthy();
    expect(screen.getByText("2 of 3")).toBeTruthy();
    expect(screen.getByText("3 of 4 nodes, 1 of 2 edges match")).toBeTruthy();
  });

  it("types a range end and turns dimming into hiding for the whole bar", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness start={PRICE} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /Product · price: 20 to 100/ }));
    const to = screen.getByLabelText("To");
    await user.clear(to);
    await user.type(to, "50{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(
      {
        mode: "dim",
        // 20 lies below the smallest price (25): that end stays open.
        filters: [expect.objectContaining({ condition: { kind: "range", max: 50 } })],
      },
      undefined,
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "hide" }),
      "Filters hide",
    );
    expect(screen.getByRole("button", { name: "Hide" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("chooses values with 'or' between them", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Add a filter" }));
    const list = screen.getByRole("dialog", { name: "Add a filter" });
    await user.click(within(list).getByRole("button", { name: /region/ }));
    const card = screen.getByRole("dialog", { name: "Filter Product · region" });
    expect(within(card).getByText(/^No value chosen: everything passes\./)).toBeTruthy();
    await user.click(within(card).getByRole("checkbox", { name: /Nord/ }));
    expect(within(card).getByText(/1 of 2 values chosen/)).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Invert" }));
    expect(within(card).getByRole("checkbox", { name: /West/ })).toHaveProperty("checked", true);
    expect(within(card).getByRole("checkbox", { name: /Nord/ })).toHaveProperty("checked", false);
  });

  it("removes a chip with Delete and moves the focus on", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const announce = vi.fn();
    render(<Harness start={PRICE} onChange={onChange} announce={announce} />);
    screen.getByRole("button", { name: /Product · price: 20 to 100/ }).focus();
    await user.keyboard("{Delete}");
    expect(onChange).toHaveBeenLastCalledWith(
      { mode: "dim", filters: [] },
      "Filter removed: Product · price",
    );
    expect(announce).toHaveBeenLastCalledWith("Filter Product · price removed.");
  });

  it("removes all filters in one undoable step", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness start={PRICE} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Remove all" }));
    expect(onChange).toHaveBeenLastCalledWith(
      { mode: "dim", filters: [] },
      "All filters removed (1)",
    );
  });

  it("says when nothing matches and offers to take the last filter back", () => {
    const none: GraphFilterSet = {
      mode: "dim",
      filters: [
        ...PRICE.filters,
        {
          id: "f2",
          target: { kind: "node" },
          property: "@degree",
          keepMissing: true,
          condition: { kind: "range", min: 50 },
        },
      ],
    };
    render(<Harness start={none} />);
    expect(screen.getByText(/Nothing matches all 2 filters/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove the last filter" })).toBeTruthy();
  });

  it("strikes through a filter whose property is not in the result", () => {
    const gone: GraphFilterSet = {
      mode: "dim",
      filters: [{ ...(PRICE.filters[0] as GraphFilterSet["filters"][number]), property: "weight" }],
    };
    render(<Harness start={gone} />);
    const chip = screen.getByRole("button", { name: /^Product · weight/ });
    expect(chip.querySelector("s")?.textContent).toBe("Product · weight");
    expect(chip.textContent).toContain("(not in this result, resting)");
  });

  it("refuses more filters than the limit", async () => {
    const user = userEvent.setup();
    const announce = vi.fn();
    render(
      <Harness
        start={PRICE}
        limits={{ maxFilters: 1, maxFilterValues: 200 }}
        announce={announce}
      />,
    );
    const add = screen.getByRole("button", { name: "Add a filter" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await user.click(add);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(announce).toHaveBeenLastCalledWith(
      "At most 1 filters per view. Remove one to add another.",
    );
  });

  it("refuses 'All' past the value limit and says so, instead of cutting the list", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness limits={{ maxFilters: 20, maxFilterValues: 1 }} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Add a filter" }));
    const list = screen.getByRole("dialog", { name: "Add a filter" });
    await user.click(within(list).getByRole("button", { name: /region/ }));
    const card = screen.getByRole("dialog", { name: "Filter Product · region" });
    onChange.mockClear();
    await user.click(within(card).getByRole("button", { name: "All" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(within(card).getByRole("alert").textContent).toBe(
      "That would be 2 values; a list holds at most 1. Choose fewer, or search and pick them one by one.",
    );
    expect(within(card).getByRole("checkbox", { name: /Nord/ })).toHaveProperty("checked", false);
  });

  it("speaks German with du", async () => {
    setLanguage("de");
    render(<Harness />);
    expect(screen.getByText("Noch kein Filter. Fang mit einer Property an:")).toBeTruthy();
  });
});
