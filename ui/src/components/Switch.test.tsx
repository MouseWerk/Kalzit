import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Switch } from "./Switch";

function Harness({ onChange }: { onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState(false);
  return (
    <>
      <span id="label">Zeitraum mitgeben</span>
      <Switch
        checked={on}
        aria-labelledby="label"
        onChange={(event) => {
          setOn(event.currentTarget.checked);
          onChange?.(event.currentTarget.checked);
        }}
      />
    </>
  );
}

describe("Switch", () => {
  it("is one native check box with the switch role, named by its label", () => {
    render(<Harness />);
    const toggle = screen.getByRole("switch", { name: "Zeitraum mitgeben" });
    expect(toggle.tagName).toBe("INPUT");
    expect(toggle.getAttribute("type")).toBe("checkbox");
    expect(toggle.classList.contains("settings-switch")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("turns on and off with a click and with Space, and says so", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const toggle = screen.getByRole("switch");
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await userEvent.keyboard(" ");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("adds a class for its place, never instead of its own", () => {
    render(<Switch checked aria-label="An" className="row__switch" onChange={() => undefined} />);
    const toggle = screen.getByRole("switch", { name: "An" });
    expect(toggle.className).toBe("settings-switch row__switch");
  });
});
