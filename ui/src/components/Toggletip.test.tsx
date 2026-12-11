import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Toggletip } from "./Toggletip";

/** The floating box (only for the eyes), if it shows. */
function box(): Element | null {
  return document.querySelector(".toggletip");
}

describe("Toggletip", () => {
  it("is a named button whose description is the text, shown or not", () => {
    render(<Toggletip label="Über Umsatz">Umsatz je Region, ohne Steuern.</Toggletip>);
    const button = screen.getByRole("button", { name: "Über Umsatz" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const described = document.getElementById(button.getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("Umsatz je Region, ohne Steuern.");
    expect(box()).toBeNull();
  });

  it("stays open after a press until the next press, Escape or leaving it", async () => {
    const user = userEvent.setup();
    render(<Toggletip label="Über Umsatz">Text</Toggletip>);
    const button = screen.getByRole("button", { name: "Über Umsatz" });
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(box()?.getAttribute("role")).toBeNull();
    expect(box()?.querySelector('[aria-hidden="true"]')?.textContent).toBe("Text");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    await user.keyboard("{Escape}");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    fireEvent.blur(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps Escape for the layer below when it is closed", () => {
    let reached = false;
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: a stand-in for a dialog's Escape
      <div
        onKeyDown={(event) => {
          if (event.key === "Escape") reached = true;
        }}
      >
        <Toggletip label="Über Umsatz">Text</Toggletip>
      </div>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Über Umsatz" }), { key: "Escape" });
    expect(reached).toBe(true);
  });
});
