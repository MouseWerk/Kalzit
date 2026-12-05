import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useExplorerOnOpen } from "./useExplorerOnOpen";

interface Props {
  id: string | null;
  fresh: boolean;
  content: number;
}

function setup(initial: Props) {
  const switchOn = vi.fn();
  const view = renderHook((props: Props) => useExplorerOnOpen(props.id, props.fresh, switchOn), {
    initialProps: initial,
  });
  return { switchOn, ...view };
}

describe("useExplorerOnOpen", () => {
  it("switches the explorer on once per newly opened exploration", () => {
    const { switchOn, rerender } = setup({ id: "a", fresh: false, content: 1 });
    expect(switchOn).toHaveBeenCalledTimes(1);

    // The viewer switched it off; new content of the same exploration (saved, restored,
    // fetched again) leaves that alone.
    rerender({ id: "a", fresh: false, content: 2 });
    rerender({ id: "a", fresh: true, content: 3 });
    expect(switchOn).toHaveBeenCalledTimes(1);

    rerender({ id: "b", fresh: false, content: 1 });
    expect(switchOn).toHaveBeenCalledTimes(2);
  });

  it("does nothing without an exploration, and only remembers one just saved here", () => {
    const { switchOn, rerender } = setup({ id: null, fresh: false, content: 0 });
    expect(switchOn).not.toHaveBeenCalled();

    rerender({ id: "new", fresh: true, content: 1 });
    rerender({ id: "new", fresh: false, content: 2 });
    expect(switchOn).not.toHaveBeenCalled();
  });
});
