import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Disclosure } from "./Disclosure";
import { Drawer } from "./Drawer";

function Details({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Details
      </button>
      <Drawer
        title="Shop-DB"
        open={open}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
      >
        <label>
          Name <input />
        </label>
        <button type="button">Testen</button>
      </Drawer>
    </>
  );
}

describe("Drawer", () => {
  it("opens as a modal dialog with one Close, focus in its body", async () => {
    const user = userEvent.setup();
    render(<Details />);
    await user.click(screen.getByRole("button", { name: "Details" }));
    const drawer = screen.getByRole("dialog", { name: "Shop-DB" });
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(drawer.className).toBe("drawer");
    const closes = within(drawer).getAllByRole("button", { name: "Close" });
    expect(closes).toHaveLength(1);
    expect(closes[0]?.closest(".drawer__header")).not.toBeNull();
    expect(document.activeElement).toBe(within(drawer).getByRole("textbox", { name: "Name" }));
  });

  it("keeps Tab inside and closes with Escape, focus back where it was", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Details onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Details" });
    await user.click(opener);
    const drawer = screen.getByRole("dialog", { name: "Shop-DB" });
    await user.tab();
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Testen" }));
    await user.tab();
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Close" }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Testen" }));
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("closes with a click on the dimmed page", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Details onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Details" }));
    const scrim = document.querySelector(".drawer-scrim");
    expect(scrim?.getAttribute("aria-hidden")).toBe("true");
    if (scrim instanceof HTMLElement) {
      await user.click(scrim);
    }
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes with the browser's Back button instead of leaving the page", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Details onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Details" }));
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("counts a disclosure's summary as the last stop before Tab goes round", async () => {
    const user = userEvent.setup();
    render(
      <Drawer title="Shop-DB" onClose={() => {}}>
        <label>
          Name <input />
        </label>
        <Disclosure summary="Erweitert">
          <p>Zeitüberschreitung</p>
        </Disclosure>
      </Drawer>,
    );
    const drawer = screen.getByRole("dialog", { name: "Shop-DB" });
    expect(document.activeElement).toBe(within(drawer).getByRole("textbox", { name: "Name" }));
    await user.tab();
    expect(document.activeElement).toBe(within(drawer).getByText("Erweitert"));
    await user.tab();
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Close" }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(within(drawer).getByText("Erweitert"));
  });
});
