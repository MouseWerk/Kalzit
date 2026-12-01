import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { POINTER_FOCUS, usePointerFocusMark } from "./pointerFocus";

function Drawing() {
  const mark = usePointerFocusMark();
  return (
    <div>
      <button type="button">Before</button>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a drawing as in GraphPanel */}
      <div data-testid="stage" tabIndex={0} role="application" aria-label="Drawing" {...mark}>
        <button type="button">Cancel</button>
      </div>
    </div>
  );
}

function setup() {
  const view = render(<Drawing />);
  const stage = view.getByTestId("stage");
  const inside = view.getByRole("button", { name: "Cancel" });
  const before = view.getByRole("button", { name: "Before" });
  const marked = () => stage.hasAttribute(POINTER_FOCUS);
  /** A press that focuses the drawing, as a mouse does (pointerdown, focus, pointerup). */
  const click = () => {
    fireEvent.pointerDown(stage);
    act(() => stage.focus());
    fireEvent.pointerUp(stage);
  };
  return { stage, inside, before, marked, click };
}

describe("usePointerFocusMark", () => {
  // jsdom's page never has the focus; here it has, as in a browser window in use.
  let pageFocus: MockInstance<() => boolean>;
  beforeEach(() => {
    pageFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks the drawing focused with the pointer, and keeps the mark after a key", () => {
    const d = setup();
    d.click();
    expect(d.marked()).toBe(true);
    fireEvent.keyDown(d.stage, { key: "Escape" });
    expect(d.marked()).toBe(true);
  });

  it("leaves the drawing unmarked when the keyboard brings the focus", () => {
    const d = setup();
    act(() => d.before.focus());
    act(() => d.stage.focus());
    expect(d.marked()).toBe(false);
  });

  it("clears the mark when the focus leaves and comes back from the keyboard", () => {
    const d = setup();
    d.click();
    act(() => d.before.focus());
    expect(d.marked()).toBe(false);
    act(() => d.stage.focus());
    expect(d.marked()).toBe(false);
  });

  it("clears the mark when the focus moves to a button inside, and back from the keyboard", () => {
    const d = setup();
    d.click();
    act(() => d.inside.focus());
    expect(d.marked()).toBe(false);
    expect(d.inside.hasAttribute(POINTER_FOCUS)).toBe(false);
    act(() => d.stage.focus());
    expect(d.marked()).toBe(false);
  });

  it("sets nothing for a press that never focuses the drawing (a touch Sigma keeps)", () => {
    const d = setup();
    act(() => d.before.focus());
    fireEvent.pointerDown(d.stage);
    fireEvent.pointerUp(d.stage);
    expect(d.marked()).toBe(false);
    // The next Tab into the drawing shows the ring.
    act(() => d.stage.focus());
    expect(d.marked()).toBe(false);
  });

  it("marks a drawing that already had the keyboard's focus when it is pressed", () => {
    const d = setup();
    act(() => d.stage.focus());
    expect(d.marked()).toBe(false);
    fireEvent.pointerDown(d.stage);
    fireEvent.pointerUp(d.stage);
    expect(d.marked()).toBe(true);
  });

  it("keeps the mark when the window loses the focus and gets it back", () => {
    const d = setup();
    d.click();
    // Another window takes the focus: the page no longer has it when the drawing blurs.
    pageFocus.mockReturnValue(false);
    act(() => d.stage.blur());
    expect(d.marked()).toBe(true);
    // Back again: the focus returns to the drawing with no element giving it.
    pageFocus.mockReturnValue(true);
    act(() => d.stage.focus());
    expect(d.marked()).toBe(true);
    fireEvent.keyDown(d.stage, { key: "Escape" });
    expect(d.marked()).toBe(true);
  });

  it("still clears the mark for the keyboard's focus from inside the page after a window switch", () => {
    const d = setup();
    d.click();
    pageFocus.mockReturnValue(false);
    act(() => d.stage.blur());
    pageFocus.mockReturnValue(true);
    act(() => d.stage.focus());
    expect(d.marked()).toBe(true);
    // Tab away within the page and back: the ring shows again.
    act(() => d.before.focus());
    expect(d.marked()).toBe(false);
    act(() => d.stage.focus());
    expect(d.marked()).toBe(false);
  });

  it("does not mark the drawing when a press focuses a button inside it", () => {
    const d = setup();
    fireEvent.pointerDown(d.inside);
    act(() => d.inside.focus());
    fireEvent.pointerUp(d.inside);
    expect(d.marked()).toBe(false);
  });
});
