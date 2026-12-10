import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Pagination } from "./Pagination";

function Pages({ onNext }: { onNext: () => void }) {
  const [page, setPage] = useState(2);
  return (
    <Pagination
      page={page}
      pageCount={3}
      onPrevious={() => setPage(page - 1)}
      onNext={() => {
        onNext();
        setPage(page + 1);
      }}
    />
  );
}

describe("Pagination", () => {
  it("is a named navigation with the position between previous and next", async () => {
    const user = userEvent.setup();
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    render(
      <Pagination
        page={2}
        pageCount={14}
        onPrevious={onPrevious}
        onNext={onNext}
        label="Audit-Log"
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Audit-Log" });
    expect(within(nav).getByText("Page 2 of 14").getAttribute("aria-live")).toBe("polite");
    await user.click(within(nav).getByRole("button", { name: "Previous page" }));
    await user.click(within(nav).getByRole("button", { name: "Next page" }));
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("marks previous unavailable on the first page and next on the last", () => {
    const { rerender } = render(
      <Pagination page={1} pageCount={3} onPrevious={() => {}} onNext={() => {}} />,
    );
    const nav = screen.getByRole("navigation", { name: "Pages" });
    const previous = within(nav).getByRole("button", { name: "Previous page" });
    const next = within(nav).getByRole("button", { name: "Next page" });
    const off = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";
    // Only marked, never disabled: a disabled button would drop the focus (next test).
    expect((previous as HTMLButtonElement).disabled).toBe(false);
    expect(off(previous)).toBe(true);
    expect(off(next)).toBe(false);
    rerender(<Pagination page={3} pageCount={3} onPrevious={() => {}} onNext={() => {}} />);
    expect(off(previous)).toBe(false);
    expect(off(next)).toBe(true);
    rerender(
      <Pagination page={2} pageCount={3} disabled onPrevious={() => {}} onNext={() => {}} />,
    );
    expect(off(previous)).toBe(true);
    expect(off(next)).toBe(true);
  });

  it("keeps the focus on next at the last page, and ignores it there", async () => {
    const user = userEvent.setup();
    const onNext = vi.fn();
    render(<Pages onNext={onNext} />);
    const next = screen.getByRole("button", { name: "Next page" });
    next.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Page 3 of 3")).toBeTruthy();
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(next);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Page 3 of 3")).toBeTruthy();
    // Shift+Tab reaches previous, which pages back.
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Previous page" }));
    await user.keyboard("{Enter}");
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
  });

  it("pages through a list that only knows whether more follow", () => {
    const { rerender } = render(
      <Pagination page={3} hasNext onPrevious={() => {}} onNext={() => {}} />,
    );
    expect(screen.getByText("Page 3")).toBeTruthy();
    const next = screen.getByRole("button", { name: "Next page" });
    expect(next.getAttribute("aria-disabled")).toBe("false");
    rerender(<Pagination page={3} hasNext={false} onPrevious={() => {}} onNext={() => {}} />);
    expect(next.getAttribute("aria-disabled")).toBe("true");
  });
});
