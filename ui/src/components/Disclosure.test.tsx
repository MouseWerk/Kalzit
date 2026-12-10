import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Disclosure } from "./Disclosure";

describe("Disclosure", () => {
  it("is the browser's own details: closed by default, opened by its summary", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <Disclosure summary="Erweiterte Optionen" onToggle={onToggle}>
        <p>Zeitüberschreitung</p>
      </Disclosure>,
    );
    const summary = screen.getByText("Erweiterte Optionen");
    expect(summary.tagName).toBe("SUMMARY");
    // No class: the shared rule for text disclosures draws its chevron.
    expect(summary.className).toBe("");
    const details = summary.closest("details");
    expect(details?.className).toBe("disclosure-block");
    expect(details?.open).toBe(false);
    // The content stays in the page, inside the details.
    expect(details?.contains(screen.getByText("Zeitüberschreitung"))).toBe(true);
    await user.click(summary);
    expect(details?.open).toBe(true);
    await vi.waitFor(() => expect(onToggle).toHaveBeenLastCalledWith(true));
  });

  it("can start open", () => {
    render(
      <Disclosure summary="Details" defaultOpen>
        <p>Text</p>
      </Disclosure>,
    );
    expect(screen.getByText("Details").closest("details")?.open).toBe(true);
  });
});
