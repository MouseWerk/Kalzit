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
});
