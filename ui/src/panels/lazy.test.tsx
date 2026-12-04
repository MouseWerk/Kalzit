import { render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import { lazyPanel } from "./lazy";

let mounts = 0;

function Panel({ title }: { title: string }) {
  useEffect(() => {
    mounts += 1;
  }, []);
  return <p>Panel {title}</p>;
}

describe("a lazily loaded panel type", () => {
  it("draws at once after a preload, without the loading line", async () => {
    const Lazy = lazyPanel(async () => Panel);
    await Lazy.preload();
    render(<Lazy title="CPU" />);
    // In the same render: no suspension, so React does not hold the panel back either.
    expect(screen.getByText("Panel CPU")).toBeTruthy();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("says it loads before its code arrived, and stays mounted once it did", async () => {
    mounts = 0;
    const Lazy = lazyPanel(async () => Panel);
    const view = render(<Lazy title="CPU" />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(await screen.findByText("Panel CPU")).toBeTruthy();
    // The code is there now; a new render of the same panel does not mount it anew.
    view.rerender(<Lazy title="RAM" />);
    expect(screen.getByText("Panel RAM")).toBeTruthy();
    expect(mounts).toBe(1);
  });
});
