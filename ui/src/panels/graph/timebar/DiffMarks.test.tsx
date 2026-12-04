import { act, render } from "@testing-library/react";
import { createRef, type RefObject } from "react";
import { describe, expect, it, vi } from "vitest";
import type { LabelFrame } from "../labelRoom";
import type { CanvasHandle, CanvasTarget } from "../SigmaCanvas";
import type { GraphView } from "../view";
import { DiffMarks, MAX_DIFF_MARKS } from "./DiffMarks";
import { DIFF } from "./diff";

/** The stage: 400 by 300 px at the page's top left. */
const STAGE = { left: 0, top: 0, width: 400, height: 300 };

function stageRef(): RefObject<HTMLElement | null> {
  const element = document.createElement("div");
  element.getBoundingClientRect = () =>
    ({
      ...STAGE,
      x: 0,
      y: 0,
      right: STAGE.width,
      bottom: STAGE.height,
      toJSON: () => ({}),
    }) as DOMRect;
  return { current: element };
}

/**
 * A canvas that places node `i` at `at(i)` on the page and drew nothing else; it counts how
 * often the drawing is read and lets the test draw frames.
 */
function stubCanvas(at: (i: number) => { x: number; y: number }) {
  const listeners = new Set<() => void>();
  const drawn = vi.fn((_margin: number): LabelFrame => ({ nodes: [], labels: [] }));
  const handle = {
    targetOf: (kind: "node" | "edge", index: number): CanvasTarget | null =>
      kind === "node" ? { kind, index, ...at(index), reach: 6 } : null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    drawn,
    drawnStamp: () => "still",
  };
  const ref = createRef<CanvasHandle>() as { current: CanvasHandle | null };
  ref.current = handle as unknown as CanvasHandle;
  const frame = () => {
    for (const listener of listeners) listener();
  };
  return { ref, drawn, frame };
}

/** Waits for the frame the marks read on. */
async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });
}

describe("the difference marks on the drawing", () => {
  it("counts only marks on the stage against the limit", async () => {
    // More new nodes off the stage than the limit, first; then a few on it.
    const off = MAX_DIFF_MARKS + 50;
    const on = 20;
    const nodes = off + on;
    const { ref } = stubCanvas((i) =>
      i < off ? { x: -1000 - i, y: -1000 } : { x: 20 * (i - off) + 10, y: 150 },
    );
    // Edges likewise: between nodes off the stage first, then between nodes on it, far apart.
    const edges = Array.from({ length: off + 5 }, (_, i) =>
      i < off
        ? { source: i, target: (i + 1) % off }
        : { source: off, target: off + (i - off) * 3 + 3 },
    );
    const view = { nodes: [], edges } as unknown as GraphView;
    const codes = {
      nodes: new Uint8Array(nodes).fill(DIFF.added),
      edges: new Uint8Array(edges.length).fill(DIFF.added),
    };
    const visible = {
      nodes: new Uint8Array(nodes).fill(1),
      edges: new Uint8Array(edges.length).fill(1),
    };
    const { container } = render(
      <DiffMarks
        canvas={ref}
        ready
        stage={stageRef()}
        view={view}
        codes={codes}
        visible={visible}
        edgeLabels={false}
      />,
    );
    await nextFrame();
    expect(container.querySelectorAll(".graph-diff__node")).toHaveLength(on);
    expect(container.querySelectorAll(".graph-diff__edge-sign")).toHaveLength(5);
  });

  it("reads the drawing once while it stays the same", async () => {
    const { ref, drawn, frame } = stubCanvas((i) => ({ x: 50 + 100 * i, y: 150 }));
    const view = { nodes: [], edges: [{ source: 0, target: 1 }] } as unknown as GraphView;
    render(
      <DiffMarks
        canvas={ref}
        ready
        stage={stageRef()}
        view={view}
        codes={{ nodes: new Uint8Array(2), edges: Uint8Array.of(DIFF.added) }}
        visible={{ nodes: Uint8Array.of(1, 1), edges: Uint8Array.of(1) }}
        edgeLabels={false}
      />,
    );
    await nextFrame();
    frame();
    await nextFrame();
    frame();
    await nextFrame();
    expect(drawn).toHaveBeenCalledTimes(1);
  });
});
