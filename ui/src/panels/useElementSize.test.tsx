import { act, render, screen } from "@testing-library/react";
import { type RefObject, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useElementSize } from "./useElementSize";

/** Counts the observer's flushSync calls; each one also commits whatever React still has pending. */
const flushes = vi.hoisted(() => ({ count: 0 }));
vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();
  return {
    ...actual,
    flushSync: <R,>(work: () => R): R => {
      flushes.count += 1;
      return actual.flushSync(work);
    },
  };
});

function Probe({ name }: { name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { width, height } = useElementSize(ref);
  return (
    <div ref={ref} data-probe={name}>
      <output aria-label={name}>{`${width}x${height}`}</output>
    </div>
  );
}

/** Measures an element another component renders. */
function Reader({ target, name }: { target: RefObject<HTMLDivElement | null>; name: string }) {
  const { width, height } = useElementSize(target);
  return <output aria-label={name}>{`${width}x${height}`}</output>;
}

/** One box and two hooks that measure it; either may go away first. */
function Shared({ a, b }: { a: boolean; b: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={ref} data-probe="box" />
      {a ? <Reader target={ref} name="a" /> : null}
      {b ? <Reader target={ref} name="b" /> : null}
    </>
  );
}

/** A box that shows up only after the hook mounted, as a chart's box does once rows arrive. */
function Late({ shown }: { shown: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { width, height } = useElementSize(ref);
  return (
    <>
      {shown ? <div ref={ref} data-probe="late" /> : null}
      <output aria-label="late">{`${width}x${height}`}</output>
    </>
  );
}

/** Shows the root font size the hook handed out with the last measurement. */
function Rem() {
  const ref = useRef<HTMLDivElement>(null);
  const { rem } = useElementSize(ref);
  return (
    <div ref={ref} data-probe="rem">
      <output aria-label="rem">{rem}</output>
    </div>
  );
}

type Entry = { target: Element; contentRect: { width: number; height: number } };
type Callback = (entries: Entry[]) => void;

/**
 * What the observer was asked to do. The hook keeps one observer for the whole module, so the
 * stub records into this object, which each test resets.
 */
const seen = {
  callbacks: [] as Callback[],
  observed: [] as Element[],
  unobserved: [] as Element[],
};

class FakeObserver {
  constructor(callback: Callback) {
    seen.callbacks.push(callback);
  }
  observe(element: Element) {
    seen.observed.push(element);
  }
  unobserve(element: Element) {
    seen.unobserved.push(element);
  }
  disconnect() {}
}

describe("useElementSize", () => {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
  const actEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
  // The module keeps one observer, made on the first measurement in this file.
  const deliver: Callback = (entries) => seen.callbacks[0]?.(entries);

  beforeEach(() => {
    seen.observed.length = 0;
    seen.unobserved.length = 0;
    vi.stubGlobal("ResizeObserver", FakeObserver);
  });

  afterEach(() => {
    scope.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  });

  it("renders new sizes before the browser paints, all charts from one observer", () => {
    const { container } = render(
      <>
        <Probe name="a" />
        <Probe name="b" />
      </>,
    );
    // One observer serves every measured element.
    expect(seen.callbacks).toHaveLength(1);
    const target = (name: string) =>
      container.querySelector(`[data-probe="${name}"]`) as HTMLElement;
    // A real observer calls back outside React, between layout and paint; act() would hide
    // whether the update is synchronous.
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    deliver([
      { target: target("a"), contentRect: { width: 321, height: 123 } },
      { target: target("b"), contentRect: { width: 200, height: 100 } },
    ]);
    // Read at once, with no await: a deferred render would still show the old sizes here.
    expect(screen.getByRole("status", { name: "a" }).textContent).toBe("321x123");
    expect(screen.getByRole("status", { name: "b" }).textContent).toBe("200x100");
  });

  it("renders nothing for a report of the size it already shows", () => {
    const { container } = render(<Probe name="d" />);
    const box = container.querySelector('[data-probe="d"]') as HTMLElement;
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    deliver([{ target: box, contentRect: { width: 300, height: 150 } }]);
    expect(screen.getByRole("status", { name: "d" }).textContent).toBe("300x150");
    // The observer's first report of a new box, a box that moved by less than a pixel and a box
    // without width yet all carry the size shown. A flushSync for them would run the effects
    // React has pending and commit what they set inside the observer's callback, where a
    // changed size of another observed box is a "ResizeObserver loop" (the panel editor's
    // variables, committed with the first report of the preview's new table).
    const before = flushes.count;
    deliver([{ target: box, contentRect: { width: 300, height: 150 } }]);
    deliver([{ target: box, contentRect: { width: 300.4, height: 150.2 } }]);
    deliver([{ target: box, contentRect: { width: 0, height: 150 } }]);
    expect(flushes.count).toBe(before);
    // A real change still renders before the browser paints.
    deliver([{ target: box, contentRect: { width: 280, height: 150 } }]);
    expect(flushes.count).toBe(before + 1);
    expect(screen.getByRole("status", { name: "d" }).textContent).toBe("280x150");
  });

  it("counts a box a layout unit short of a whole pixel as that pixel", () => {
    const { container } = render(<Probe name="c" />);
    const box = container.querySelector('[data-probe="c"]') as HTMLElement;
    act(() => deliver([{ target: box, contentRect: { width: 256, height: 232 } }]));
    expect(screen.getByRole("status", { name: "c" }).textContent).toBe("256x232");
    // The grid's tracks shift by 1/64 px as a dragged panel's placeholder moves.
    act(() => deliver([{ target: box, contentRect: { width: 255.984375, height: 232 } }]));
    expect(screen.getByRole("status", { name: "c" }).textContent).toBe("256x232");
    // A box that really is smaller still rounds down.
    act(() => deliver([{ target: box, contentRect: { width: 255.5, height: 231.9 } }]));
    expect(screen.getByRole("status", { name: "c" }).textContent).toBe("255x231");
  });

  it.each([
    ["a", "b"],
    ["b", "a"],
  ] as const)(
    "keeps a shared element observed until both hooks are gone (%s first)",
    (first, last) => {
      const shown = { a: true, b: true };
      const { container, rerender } = render(<Shared {...shown} />);
      const box = container.querySelector('[data-probe="box"]') as HTMLElement;
      // Observed once, for both hooks.
      expect(seen.observed.filter((element) => element === box)).toHaveLength(1);

      shown[first] = false;
      rerender(<Shared {...shown} />);
      expect(seen.unobserved).not.toContain(box);
      // The remaining hook still gets the new size.
      act(() => deliver([{ target: box, contentRect: { width: 300, height: 150 } }]));
      expect(screen.getByRole("status", { name: last }).textContent).toBe("300x150");

      shown[last] = false;
      rerender(<Shared {...shown} />);
      expect(seen.unobserved.filter((element) => element === box)).toHaveLength(1);
    },
  );

  it("hands out the root font size read with each measurement, not while rendering", () => {
    const root = document.documentElement;
    const { container } = render(<Rem />);
    const box = container.querySelector('[data-probe="rem"]') as HTMLElement;
    // A denser or roomier look sets another root font size, which resizes the boxes.
    root.style.fontSize = "20px";
    try {
      act(() => deliver([{ target: box, contentRect: { width: 300, height: 150 } }]));
      expect(screen.getByRole("status", { name: "rem" }).textContent).toBe("20");
    } finally {
      root.style.removeProperty("font-size");
    }
  });

  it("measures a box that appears after the hook mounted, and lets go of one that leaves", () => {
    const { container, rerender } = render(<Late shown={false} />);
    // Nothing to measure yet: the fallback size, and nothing observed.
    expect(screen.getByRole("status", { name: "late" }).textContent).toBe("640x220");
    expect(seen.observed).toHaveLength(0);

    rerender(<Late shown />);
    const box = container.querySelector('[data-probe="late"]') as HTMLElement;
    expect(seen.observed).toContain(box);
    act(() => deliver([{ target: box, contentRect: { width: 280, height: 160 } }]));
    expect(screen.getByRole("status", { name: "late" }).textContent).toBe("280x160");

    rerender(<Late shown={false} />);
    expect(seen.unobserved).toContain(box);
  });
});
