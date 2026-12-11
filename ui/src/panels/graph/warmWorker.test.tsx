import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildGraphModel, edgeWidths, nodeSizes } from "./model";
import { generateGraph } from "./test/generate";
import { setLayoutWorkerFactory, useGraphLayout, warmLayoutWorker } from "./useGraphLayout";
import { buildView } from "./view";

/** A stand-in for the browser's Worker: counts the workers made and the ones stopped. */
class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  posted = 0;
  terminated = false;
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage() {
    this.posted++;
  }
  terminate() {
    this.terminated = true;
  }
}

function graphView(seed: number) {
  const model = buildGraphModel([generateGraph(40, 80, seed)], { nodeLimit: 100, caption: "" });
  return buildView(model, {
    sizes: nodeSizes(model, "degree"),
    widths: edgeWidths(model, ""),
    groups: Int32Array.from(model.nodes, (n) => n.label),
    cluster: false,
    open: new Set(),
    clusterCaption: (label) => label,
    unlabelled: "",
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWorker.made = [];
});

describe("the layout worker started ahead", () => {
  it("is started once and taken by the first layout; later layouts start their own", () => {
    vi.stubGlobal("Worker", FakeWorker);
    warmLayoutWorker();
    warmLayoutWorker();
    expect(FakeWorker.made).toHaveLength(1);
    const ahead = FakeWorker.made[0] as FakeWorker;

    const firstView = graphView(1);
    const first = renderHook(() => useGraphLayout(firstView, "force"));
    // The first layout's request goes to the worker started ahead, no new one is made.
    expect(FakeWorker.made).toHaveLength(1);
    expect(ahead.posted).toBe(1);
    first.unmount();
    expect(ahead.terminated).toBe(true);

    const secondView = graphView(2);
    const second = renderHook(() => useGraphLayout(secondView, "force"));
    expect(FakeWorker.made).toHaveLength(2);
    expect(FakeWorker.made[1]?.posted).toBe(1);
    second.unmount();
  });

  it("is stopped, not used, once another way of making workers is set", () => {
    vi.stubGlobal("Worker", FakeWorker);
    warmLayoutWorker();
    const ahead = FakeWorker.made[0] as FakeWorker;
    const own = new FakeWorker();
    const restore = setLayoutWorkerFactory(() => own as unknown as Worker);
    try {
      const view = graphView(3);
      const { unmount } = renderHook(() => useGraphLayout(view, "force"));
      expect(ahead.terminated).toBe(true);
      expect(ahead.posted).toBe(0);
      expect(own.posted).toBe(1);
      unmount();
    } finally {
      restore();
    }
  });

  it("is not started while another way of making workers is set", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const restore = setLayoutWorkerFactory(() => null);
    try {
      warmLayoutWorker();
      expect(FakeWorker.made).toHaveLength(0);
    } finally {
      restore();
    }
  });
});
