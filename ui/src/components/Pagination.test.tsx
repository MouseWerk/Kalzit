import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Pagination } from "./Pagination";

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

  it("has no previous on the first page and no next on the last", () => {
    const { rerender } = render(
      <Pagination page={1} pageCount={3} onPrevious={() => {}} onNext={() => {}} />,
    );
    const nav = screen.getByRole("navigation", { name: "Pages" });
    const previous = within(nav).getByRole("button", { name: "Previous page" });
    const next = within(nav).getByRole("button", { name: "Next page" });
    expect((previous as HTMLButtonElement).disabled).toBe(true);
    expect((next as HTMLButtonElement).disabled).toBe(false);
    rerender(<Pagination page={3} pageCount={3} onPrevious={() => {}} onNext={() => {}} />);
    expect((previous as HTMLButtonElement).disabled).toBe(false);
    expect((next as HTMLButtonElement).disabled).toBe(true);
    rerender(
      <Pagination page={2} pageCount={3} disabled onPrevious={() => {}} onNext={() => {}} />,
    );
    expect((previous as HTMLButtonElement).disabled).toBe(true);
    expect((next as HTMLButtonElement).disabled).toBe(true);
  });

  it("pages through a list that only knows whether more follow", () => {
    const { rerender } = render(
      <Pagination page={3} hasNext onPrevious={() => {}} onNext={() => {}} />,
    );
    expect(screen.getByText("Page 3")).toBeTruthy();
    const next = screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    rerender(<Pagination page={3} hasNext={false} onPrevious={() => {}} onNext={() => {}} />);
    expect(next.disabled).toBe(true);
  });
});
