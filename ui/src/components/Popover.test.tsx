import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Popover } from "./Popover";

function Why({ onClose }: { onClose?: (returnFocus: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  function close(returnFocus: boolean) {
    onClose?.(returnFocus);
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? "why" : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        Warum?
      </button>
      <Popover open={open} onClose={close} anchorRef={buttonRef} id="why" title="Woher das kommt">
        <p>Deine Rolle: Bearbeiter</p>
        <button type="button">Mehr</button>
      </Popover>
      <button type="button">Danach</button>
    </>
  );
}

describe("Popover", () => {
  it("opens as a dialog named by its heading, which takes focus", async () => {
    const user = userEvent.setup();
    render(<Why />);
    await user.click(screen.getByRole("button", { name: "Warum?" }));
    const popover = screen.getByRole("dialog", { name: "Woher das kommt" });
    expect(popover.id).toBe("why");
    expect(popover.className).toBe("popover");
    expect(popover.getAttribute("aria-modal")).toBeNull();
    expect(document.activeElement).toBe(
      within(popover).getByRole("heading", { name: "Woher das kommt" }),
    );
    expect(within(popover).getByText("Deine Rolle: Bearbeiter")).toBeTruthy();
  });

  it("closes with Escape and gives focus back to its button", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Why onClose={onClose} />);
    const button = screen.getByRole("button", { name: "Warum?" });
    await user.click(button);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("closes on a click outside and on Tab out of it, and stays open for a click inside", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Why onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Warum?" }));
    await user.click(screen.getByText("Deine Rolle: Bearbeiter"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Danach" }));
    expect(onClose).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Warum?" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mehr" }));
    await user.tab();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
