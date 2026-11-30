import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadAreas } from "../../../i18n/i18n";
import type { CanvasHandle } from "../SigmaCanvas";
import { Minimap } from "./Minimap";

beforeAll(() => loadAreas("graphStyle", "graphCanvas"));

describe("the minimap's own fold button", () => {
  it("folds from its top right corner, named with its key", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <Minimap canvas={createRef<CanvasHandle>()} ready={false} open onToggle={onToggle} />,
    );
    const fold = screen.getByRole("button", { name: /^Hide overview/ });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(fold.getAttribute("aria-keyshortcuts")).toBe("M");
    expect(fold.closest(".graph-minimap")?.querySelector(".graph-minimap__canvas")).toBeTruthy();
    expect(container.querySelector(".graph-minimap__fold")).toBe(fold);
    await user.click(fold);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("folded, leaves a short Overview button in the same place and no drawing", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <Minimap canvas={createRef<CanvasHandle>()} ready={false} open={false} onToggle={onToggle} />,
    );
    const show = screen.getByRole("button", { name: /^Show overview/ });
    expect(show.textContent).toBe("Overview");
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".graph-minimap__canvas")).toBeNull();
    expect(container.querySelector(".graph-minimap")?.hasAttribute("data-open")).toBe(false);
    await user.click(show);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
