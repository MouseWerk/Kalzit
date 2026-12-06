import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dismissToast, showToast, TOAST_MS, UNDO_TOAST_MS } from "../lib/toasts";
import { TOAST_REST_MS, Toaster } from "./Toaster";

afterEach(() => {
  act(() => dismissToast());
  vi.useRealTimers();
});

const toastOf = (text: string) => screen.getByText(text).closest(".toast") as HTMLElement;

describe("the toaster", () => {
  it("stacks an error, a pending Undo and a confirmation, each in its place", () => {
    render(<Toaster />);
    act(() => {
      showToast({ message: "Saved." });
      showToast({ message: "Removed.", undo: () => {} });
      showToast({ message: "Failed.", error: true });
    });
    const order = [...document.querySelectorAll(".toast")].map((toast) => toast.textContent);
    expect(order[0]).toContain("Failed.");
    expect(order[1]).toContain("Removed.");
    expect(order[2]).toContain("Saved.");
    expect(toastOf("Failed.").getAttribute("data-kind")).toBe("error");
    expect(toastOf("Failed.").closest('[role="alert"]')).not.toBeNull();
    expect(toastOf("Saved.").closest('[role="status"]')).not.toBeNull();
    // Every toast closes with one X named Dismiss; Undo is a button of its own.
    expect(screen.getAllByRole("button", { name: "Dismiss" })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("draws an info toast with the info icon and a confirmation with the check", () => {
    render(<Toaster />);
    act(() => {
      showToast({ message: "Kept your input.", tone: "info" });
      showToast({ message: "Removed.", undo: () => {} });
    });
    expect(toastOf("Kept your input.").getAttribute("data-kind")).toBe("info");
    expect(toastOf("Removed.").getAttribute("data-kind")).toBe("success");
  });

  it("lets a confirmation go after its time, one with Undo or an action later, an error never", () => {
    vi.useFakeTimers();
    render(<Toaster />);
    act(() => {
      showToast({ message: "Saved." });
      showToast({ message: "Moved.", undo: () => {} });
      showToast({ message: "Failed.", error: true });
    });
    act(() => vi.advanceTimersByTime(TOAST_MS - 1));
    expect(screen.getByText("Saved.")).toBeTruthy();
    act(() => vi.advanceTimersByTime(2));
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(screen.getByText("Moved.")).toBeTruthy();
    act(() => vi.advanceTimersByTime(UNDO_TOAST_MS - TOAST_MS));
    expect(screen.queryByText("Moved.")).toBeNull();
    act(() => vi.advanceTimersByTime(UNDO_TOAST_MS * 10));
    expect(screen.getByText("Failed.")).toBeTruthy();

    act(() => {
      showToast({ message: "Shown.", action: { label: "Open", run: () => {} } });
    });
    act(() => vi.advanceTimersByTime(TOAST_MS + 1));
    expect(screen.getByText("Shown.")).toBeTruthy();
    act(() => vi.advanceTimersByTime(UNDO_TOAST_MS - TOAST_MS));
    expect(screen.queryByText("Shown.")).toBeNull();
  });

  it("goes on with the time that was left after a hold, but never less than a short rest", () => {
    vi.useFakeTimers();
    render(<Toaster />);
    act(() => {
      showToast({ message: "Saved." });
    });
    act(() => vi.advanceTimersByTime(TOAST_MS - 500));
    fireEvent.pointerEnter(toastOf("Saved."));
    act(() => vi.advanceTimersByTime(TOAST_MS * 3));
    fireEvent.pointerLeave(toastOf("Saved."));
    act(() => vi.advanceTimersByTime(TOAST_REST_MS - 1));
    expect(screen.getByText("Saved.")).toBeTruthy();
    act(() => vi.advanceTimersByTime(2));
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("waits while the window is hidden", () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      render(<Toaster />);
      act(() => {
        showToast({ message: "Saved." });
      });
      act(() => vi.advanceTimersByTime(TOAST_MS * 3));
      expect(screen.getByText("Saved.")).toBeTruthy();
      state.mockReturnValue("visible");
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      act(() => vi.advanceTimersByTime(TOAST_MS + 1));
      expect(screen.queryByText("Saved.")).toBeNull();
    } finally {
      state.mockRestore();
    }
  });

  it("runs Undo once and closes, and Escape dismisses the toast that has the focus", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Before</button>
        <main id="main" tabIndex={-1}>
          content
        </main>
        <Toaster />
      </>,
    );
    const undo = vi.fn();
    act(() => {
      showToast({ message: "Removed.", undo });
    });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Removed.")).toBeNull();

    const before = screen.getByRole("button", { name: "Before" });
    before.focus();
    act(() => {
      showToast({ message: "Failed.", error: true });
    });
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Dismiss" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Failed.")).toBeNull();
    expect(document.activeElement).toBe(before);
  });
});
