import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadAreas } from "../../../i18n/i18n";
import { EMPTY_HISTORY } from "./history";
import { RowTools, type RowToolsProps } from "./RowTools";

beforeAll(() => loadAreas("graphStyle", "graphCanvas"));
afterEach(() => vi.restoreAllMocks());

/** Widths by element, as a narrow row would lay them out: the tools never fit, so it wraps. The
 * tools render beside the row here; the row holds only its other controls. */
function layout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const width = this.classList.contains("graph__toolbar")
      ? 300
      : this.classList.contains("row-rest")
        ? 280
        : this.closest(".graph__row-tools") !== null
          ? 120
          : 0;
    return { width, height: 24, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 24 } as DOMRect;
  });
}

function setup() {
  const row = document.createElement("div");
  row.className = "graph__toolbar";
  const rest = document.createElement("span");
  rest.className = "row-rest";
  row.append(rest);
  document.body.append(row);
  const onWrap = vi.fn();
  const onLevel = vi.fn();
  const props: RowToolsProps = {
    row,
    onWrap,
    onLevel,
    title: "Shop",
    tool: "pointer",
    locked: false,
    searching: false,
    history: EMPTY_HISTORY,
    onTool: vi.fn(),
    onSearch: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onGoTo: vi.fn(),
    onZoom: vi.fn(),
    onFit: vi.fn(),
  };
  return { row, onWrap, onLevel, props };
}

describe("the canvas tools in the toolbar row", () => {
  it("tells the panel a fold or a wrap once, not again on a render with the same data", () => {
    layout();
    const { onWrap, onLevel, props } = setup();
    const view = render(<RowTools {...props} />);
    expect(onLevel).toHaveBeenCalledTimes(1);
    expect(onLevel).toHaveBeenLastCalledWith("tight");
    expect(onWrap).toHaveBeenCalledTimes(1);
    expect(onWrap).toHaveBeenLastCalledWith(true);
    // The panel renders again (a hover, a drag) with new callbacks and the same data.
    for (let i = 0; i < 3; i++) {
      view.rerender(<RowTools {...props} onTool={vi.fn()} onSearch={vi.fn()} />);
    }
    expect(onLevel).toHaveBeenCalledTimes(1);
    expect(onWrap).toHaveBeenCalledTimes(1);
  });

  it("leaves the row unwrapped when it goes", () => {
    layout();
    const { onWrap, props } = setup();
    const view = render(<RowTools {...props} />);
    expect(onWrap).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(onWrap).toHaveBeenLastCalledWith(false);
  });

  it("runs the panel's latest callback when only a callback changed", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    const history: RowToolsProps["history"] = {
      steps: [{ id: 1, label: "Moved: Anna", at: 0, undo: () => undefined, redo: () => undefined }],
      done: 1,
    };
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<RowTools {...props} history={history} onUndo={first} />);
    view.rerender(<RowTools {...props} history={history} onUndo={second} />);
    const shown = view.container.querySelector(".graph__row-tools-shown") as HTMLElement;
    await user.click(
      Array.from(shown.querySelectorAll("button")).find((b) =>
        (b.getAttribute("aria-label") ?? "").startsWith("Undo"),
      ) as HTMLElement,
    );
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("group", { name: "Canvas tools: Shop" })).toHaveLength(1);
  });

  it("ends with the row wrapped under StrictMode when it needs to wrap", () => {
    layout();
    const { onWrap, props } = setup();
    render(
      <StrictMode>
        <RowTools {...props} />
      </StrictMode>,
    );
    expect(onWrap).toHaveBeenLastCalledWith(true);
  });
});
