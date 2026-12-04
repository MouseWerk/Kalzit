import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

/** The footer bar of the open dialog, if it draws one. */
function footerBar(): Element | null {
  return screen.getByRole("dialog", { name: "Details" }).querySelector(".dialog__footer");
}

describe("Dialog", () => {
  it("has one Close, in its title line", () => {
    render(
      <Dialog title="Details" onClose={() => {}}>
        <p>Text</p>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Details" });
    const closes = within(dialog).getAllByRole("button", { name: "Close" });
    expect(closes).toHaveLength(1);
    expect(closes[0]?.closest(".dialog__header")).not.toBeNull();
  });

  it("draws a footer bar only for real actions, never an empty one", () => {
    for (const footer of [undefined, null, false]) {
      const { unmount } = render(
        <Dialog title="Details" onClose={() => {}} footer={footer}>
          <p>Text</p>
        </Dialog>,
      );
      expect(footerBar(), `footer=${String(footer)}`).toBeNull();
      unmount();
    }
    render(
      <Dialog
        title="Details"
        onClose={() => {}}
        footer={<Button variant="primary">Install</Button>}
      >
        <p>Text</p>
      </Dialog>,
    );
    expect(footerBar()?.textContent).toBe("Install");
  });
});
