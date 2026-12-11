import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SegmentedControl } from "./SegmentedControl";

const THEMES = [
  { value: "light", label: "Hell" },
  { value: "dark", label: "Dunkel" },
  { value: "system", label: "System" },
  { value: "contrast", label: "Hoher Kontrast", disabled: true },
] as const;

type Theme = (typeof THEMES)[number]["value"];

function Harness({ onChange }: { onChange?: (value: Theme) => void }) {
  const [value, setValue] = useState<Theme>("light");
  return (
    <SegmentedControl
      label="Farbschema"
      value={value}
      options={THEMES}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

afterEach(() => vi.restoreAllMocks());

describe("SegmentedControl", () => {
  it("is a named radio group with the chosen part checked and the only tab stop", () => {
    render(<Harness />);
    const group = screen.getByRole("radiogroup", { name: "Farbschema" });
    expect(group.classList.contains("segmented-control")).toBe(true);
    const light = screen.getByRole("radio", { name: "Hell" });
    expect(light.getAttribute("aria-checked")).toBe("true");
    expect(light.getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("radio", { name: "Dunkel" }).getAttribute("tabindex")).toBe("-1");
    expect(screen.getByRole("radio", { name: "Hoher Kontrast" })).toHaveProperty("disabled", true);
  });

  it("chooses a part on a click, and nothing when the chosen one is clicked again", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Dunkel" }));
    await userEvent.click(screen.getByRole("radio", { name: "Dunkel" }));
    expect(onChange.mock.calls).toEqual([["dark"]]);
    expect(screen.getByRole("radio", { name: "Dunkel" }).getAttribute("aria-checked")).toBe("true");
  });

  it("moves and chooses with the arrow keys, skipping a part that cannot be chosen", () => {
    render(<Harness />);
    const light = screen.getByRole("radio", { name: "Hell" });
    fireEvent.keyDown(light, { key: "ArrowLeft" });
    // Past the start it wraps to the end, over the locked "Hoher Kontrast".
    const system = screen.getByRole("radio", { name: "System" });
    expect(system.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(system);
    fireEvent.keyDown(system, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Hell" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Hell" }), { key: "ArrowDown" });
    expect(screen.getByRole("radio", { name: "Dunkel" }).getAttribute("aria-checked")).toBe("true");
  });

  it("stacks into a full-width list where its row is wider than the room, never wraps", () => {
    let room = 200;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("room") ? room : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      // The row of four parts needs 320 px; stacked it is as wide as its room.
      const width = this.hasAttribute("data-stacked") ? room : 320;
      return new DOMRect(0, 0, this.classList.contains("segmented-control") ? width : 0, 32);
    });
    let resized: () => void = () => undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = render(
      <div className="room">
        <Harness />
      </div>,
    );
    const group = container.querySelector(".segmented-control");
    expect(group?.hasAttribute("data-stacked")).toBe(true);
    // Room for the row again: back to one row.
    room = 400;
    resized();
    expect(group?.hasAttribute("data-stacked")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("keeps a tab stop when the chosen part cannot be chosen: the first one that can", () => {
    render(
      <SegmentedControl
        label="Farbschema"
        value="contrast"
        options={[
          { value: "contrast", label: "Hoher Kontrast", disabled: true },
          { value: "light", label: "Hell" },
          { value: "dark", label: "Dunkel" },
        ]}
        onChange={() => undefined}
      />,
    );
    const contrast = screen.getByRole("radio", { name: "Hoher Kontrast" });
    expect(contrast.getAttribute("aria-checked")).toBe("true");
    expect(contrast.getAttribute("tabindex")).toBe("-1");
    expect(screen.getByRole("radio", { name: "Hell" }).getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("radio", { name: "Dunkel" }).getAttribute("tabindex")).toBe("-1");
  });

  it("measures again when the options change, not on every render with inline options", () => {
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const shown = (values: readonly string[], tick: number) => (
      <div className="cell" data-tick={tick}>
        <SegmentedControl
          label="Farbschema"
          value="a"
          // A new array on every render, as callers write it.
          options={values.map((value) => ({ value, label: value }))}
          onChange={() => undefined}
        />
      </div>
    );
    const { rerender } = render(shown(["a", "b"], 0));
    const groupMeasures = () =>
      measure.mock.contexts.filter(
        (context) => (context as HTMLElement).classList?.contains("segmented-control") === true,
      ).length;
    const first = groupMeasures();
    expect(first).toBeGreaterThan(0);
    rerender(shown(["a", "b"], 1));
    rerender(shown(["a", "b"], 2));
    expect(groupMeasures()).toBe(first);
    rerender(shown(["a", "b", "c"], 3));
    expect(groupMeasures()).toBeGreaterThan(first);
  });

  it("says in development when its parent is not a cell of its own", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(
      <div>
        <span>Farbschema</span>
        <SegmentedControl
          label="Farbschema"
          value="light"
          options={[{ value: "light", label: "Hell" }]}
          onChange={() => undefined}
        />
      </div>,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("SegmentedControl: its parent holds other elements too"),
      expect.anything(),
    );
    warn.mockClear();
    render(
      <div>
        <SegmentedControl
          label="Farbschema"
          value="light"
          options={[{ value: "light", label: "Hell" }]}
          onChange={() => undefined}
        />
      </div>,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("has a small size, and names a part whose label is only an icon", () => {
    render(
      <div>
        <SegmentedControl
          label="Ansicht"
          size="small"
          value="graph"
          options={[
            { value: "graph", label: <svg aria-hidden="true" />, name: "Graph" },
            { value: "table", label: "Tabelle" },
          ]}
          onChange={() => undefined}
        />
      </div>,
    );
    expect(screen.getByRole("radiogroup", { name: "Ansicht" }).className).toBe(
      "segmented-control segmented-control--small",
    );
    const graph = screen.getByRole("radio", { name: "Graph" });
    expect(graph.getAttribute("aria-checked")).toBe("true");
    expect(graph.getAttribute("title")).toBe("Graph");
    expect(screen.getByRole("radio", { name: "Tabelle" }).getAttribute("aria-label")).toBeNull();
  });
});
