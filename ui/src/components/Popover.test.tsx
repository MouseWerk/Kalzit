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

function Level() {
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} type="button">
        Anker
      </button>
      <Popover open onClose={() => {}} anchorRef={ref} title="Oben" headingLevel={2}>
        <p>Text</p>
      </Popover>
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

  it("names itself with an h3 by default and with the level it is given", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Why />);
    await user.click(screen.getByRole("button", { name: "Warum?" }));
    expect(screen.getByRole("heading", { name: "Woher das kommt", level: 3 })).toBeTruthy();
    unmount();
    render(<Level />);
    expect(screen.getByRole("heading", { name: "Oben", level: 2 })).toBeTruthy();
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
