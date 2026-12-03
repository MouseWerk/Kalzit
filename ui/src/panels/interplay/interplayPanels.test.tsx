import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Frame } from "../../api/generated/shapes";
import { getPanel } from "../registry";
import type { AnyPanelPlugin } from "../types";
import { InterplayChip } from "./InterplayChip";
import { createInterplayStore, InterplayContext, PanelPartContext } from "./store";

const orders = (names: readonly string[]): Frame => ({
  fields: [
    { name: "order", type: "string", values: names.map((_, i) => `A-${i + 1}`) },
    { name: "customer", type: "string", values: [...names] },
  ],
});

const PART = {
  settings: { give: true, take: true, keys: [], fields: [] },
  source: "orders",
  title: "Orders",
};

/** A table that gives its rows under the key `customer`, with the dashboard's chip beside it. */
function board(frame: Frame, store: ReturnType<typeof createInterplayStore>) {
  const plugin = getPanel("table") as AnyPanelPlugin;
  const { Panel } = plugin;
  return (
    <InterplayContext value={store}>
      <InterplayChip />
      <PanelPartContext value={PART}>
        <Panel
          frames={[frame]}
          options={plugin.options({})}
          timeRange={{ from: 0, to: 1 }}
          title="Orders"
        />
      </PanelPartContext>
    </InterplayContext>
  );
}

describe("a table that gives its rows", () => {
  it("takes back what it gave when a new answer arrives", () => {
    const store = createInterplayStore(new Set(["customer"]));
    const view = render(board(orders(["Ana", "Ben"]), store));
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose row 1" }));
    expect(store.get()?.values).toEqual({ customer: ["Ana"] });
    expect(screen.getByText("Selection from “Orders”: 1 row")).toBeTruthy();

    act(() => view.rerender(board(orders(["Clara", "Ana"]), store)));
    expect(store.get()).toBeNull();
    expect(screen.queryByText("Selection from “Orders”: 1 row")).toBeNull();
    expect(
      (screen.getByRole("checkbox", { name: "Choose row 1" }) as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("leaves another panel's selection alone when its own answer changes", () => {
    const store = createInterplayStore(new Set(["customer"]));
    const view = render(board(orders(["Ana", "Ben"]), store));
    act(() =>
      store.give("graph", {
        source: "graph",
        title: "Customers",
        count: 1,
        what: "nodes",
        values: { customer: ["Ben"] },
        capped: 0,
      }),
    );
    act(() => view.rerender(board(orders(["Ben", "Clara"]), store)));
    expect(store.get()?.source).toBe("graph");
  });
});
