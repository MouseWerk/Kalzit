import { act, render } from "@testing-library/react";
import Graph from "graphology";
import { createRef } from "react";
import type { CameraState } from "sigma/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../api/generated/shapes";
import { installWebGLStub } from "../../test/webglStub";
import { DEFAULT_STYLE } from "./drawing";
import { EDGE_CHUNK, handOver } from "./handover";
import { seedPositions } from "./layoutEngine";
import { buildGraphModel, edgeWidths, nodeSizes } from "./model";
import type { CanvasHandle, LiveProps } from "./SigmaCanvas";
import {
  allVisible,
  buildView,
  type GraphView,
  LABEL_BUDGET,
  labelBudgetFor,
  labelRanks,
} from "./view";

/**
 * The real renderer (Sigma 4 with graphology) under a WebGL stand-in: what it does with edges
 * added after the hand-over. Sigma indexes parallel edges for the graph it was constructed with;
 * a graph given to it later with `setGraph` is not indexed, and adding an edge to it throws.
 * The hand-over must therefore build the renderer for its graph and add the later chunks there.
 */
let restore: () => void;
let SigmaClass: typeof import("sigma").default;
let createRenderer: typeof import("./SigmaCanvas").createRenderer;
let countRedraws: typeof import("./SigmaCanvas").countRedraws;
let collidingLabels: typeof import("./labelRoom").collidingLabels;
let displayDataOf: typeof import("./labelRoom").displayDataOf;
let drawnFrame: typeof import("./labelRoom").drawnFrame;
let keysStamp: typeof import("./labelRoom").keysStamp;
let SigmaCanvas: typeof import("./SigmaCanvas").SigmaCanvas;
let FramedSigma: typeof import("./SigmaCanvas").FramedSigma;

beforeAll(async () => {
  restore = installWebGLStub();
  // Sigma reads WebGL constants while its module loads, so it loads after the stand-in.
  SigmaClass = (await import("sigma")).default;
  ({ countRedraws, createRenderer, FramedSigma, SigmaCanvas } = await import("./SigmaCanvas"));
  ({ collidingLabels, displayDataOf, drawnFrame, keysStamp } = await import("./labelRoom"));
});

afterAll(() => restore());

function bigView(edgeCount: number) {
  // Mostly distinct node pairs: large groups of parallel edges are slow in the renderer's index.
  const count = 2_000;
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    labels: ["L"],
    properties: {},
  }));
  const edges = Array.from({ length: edgeCount }, (_, i) => ({
    id: `e${i}`,
    type: "T",
    from: `n${i % count}`,
    to: `n${(i * 7 + 1 + Math.floor(i / count)) % count}`,
    properties: {},
  }));
  const set: GraphSet = {
    nodes,
    edges,
    schema: { labels: ["L"], edgeTypes: ["T"], propertyKeys: {} },
  };
  const model = buildGraphModel([set], { nodeLimit: 5_000, caption: "" });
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

function canvasProps(view: GraphView, camera: { current: CameraState | null }) {
  return {
    view,
    positions: seedPositions(view.nodes.length),
    palette: {
      series: ["#111111"],
      dimmed: ["#eeeeee"],
      neutral: "#333333",
      neutralDimmed: "#cccccc",
      edge: "#444444",
      edgeDimmed: "#bbbbbb",
      text: "#000000",
      background: "#ffffff",
      font: "sans-serif",
      boldWeight: "600",
      selection: "#eeeeee",
      ramps: { blues: [], gyr: [], grays: [] },
      dimmedRamps: { blues: [], gyr: [], grays: [] },
    },
    visibility: allVisible(view),
    ranks: labelRanks(view),
    selected: new Set<number>(),
    primary: null,
    neighbours: new Set<number>(),
    drawStyle: DEFAULT_STYLE,
    reducedMotion: true,
    camera,
    onPick: () => undefined,
    onGestureHint: () => undefined,
  };
}

function host(): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
}

describe("handing a graph to the renderer", () => {
  it("fails in Sigma when edges are added to a graph given with setGraph", () => {
    const first = new Graph({ type: "directed", multi: true });
    first.addNode("a", { x: 0, y: 0, size: 1 });
    first.addNode("b", { x: 1, y: 1, size: 1 });
    const renderer = new SigmaClass(first, host(), { settings: { allowInvalidContainer: true } });
    const second = first.copy();
    renderer.setGraph(second);
    expect(() => second.addEdgeWithKey("e1", "a", "b", { size: 1 })).toThrow(/could not find/);
    renderer.kill();
  });

  it("draws every edge of a view larger than one chunk, added to the renderer's own graph", () => {
    const view = bigView(EDGE_CHUNK * 2 + 10);
    const frames: (() => void)[] = [];
    const live = { current: { ratioBucket: 0, props: canvasProps(view, { current: null }) } };
    const handover = handOver(
      view,
      live.current.props.positions,
      (graph) => createRenderer(graph, host(), live),
      { schedule: (cb) => frames.push(cb), cancel: () => undefined },
    );
    // Every later chunk goes into the graph the renderer was built for, without an error.
    while (frames.length > 0) frames.shift()?.();
    expect(handover.renderer.getGraph()).toBe(handover.graph);
    expect(handover.graph.size).toBe(view.edges.length);
    // The renderer indexed the last edge too: it has its parallel-edge state.
    const last = `e${view.edges.length - 1}`;
    expect(handover.renderer.getEdgeState(last).parallelCount).toBeGreaterThan(0);
    handover.renderer.kill();
  });
});

describe("the first drawing's box", () => {
  function twoNodes() {
    const graph = new Graph({ type: "directed", multi: true });
    graph.addNode("a", { x: 0, y: 0, size: 1 });
    graph.addNode("b", { x: 1, y: 1, size: 1 });
    return graph;
  }
  it("is set at the renderer's first refresh only, for the graph it was given to", () => {
    const framed = twoNodes();
    const other = twoNodes();
    const bbox = { x: [-5, 5] as [number, number], y: [-3, 3] as [number, number] };
    FramedSigma.frame(framed, bbox);
    const setBox = vi.spyOn(SigmaClass.prototype, "setCustomBBox");
    try {
      // Another graph's renderer does not take it.
      const plain = new FramedSigma(other, host(), { settings: { allowInvalidContainer: true } });
      expect(setBox).not.toHaveBeenCalled();
      plain.kill();
      // The constructor's own refresh takes it, once; later refreshes leave it alone.
      const renderer = new FramedSigma(framed, host(), {
        settings: { allowInvalidContainer: true },
      });
      expect(setBox).toHaveBeenCalledTimes(1);
      expect(renderer.getCustomBBox()).toEqual(bbox);
      renderer.refresh();
      expect(setBox).toHaveBeenCalledTimes(1);
      renderer.kill();
      // It was used up: a second renderer of the same graph starts without it.
      const again = new FramedSigma(framed, host(), { settings: { allowInvalidContainer: true } });
      expect(setBox).toHaveBeenCalledTimes(1);
      again.kill();
    } finally {
      setBox.mockRestore();
    }
  });
});

describe("label picking", () => {
  it("drops the picking pass of the label programs and keeps the one of nodes", () => {
    // Labels are drawn with a picking shader that writes nothing, which Chromium refuses on
    // every frame (labelPicking.ts); nodes and edges keep theirs, so clicks still pick them.
    const view = bigView(10);
    const live = { current: { ratioBucket: 0, props: canvasProps(view, { current: null }) } };
    const handover = handOver(view, live.current.props.positions, (graph) =>
      createRenderer(graph, host(), live),
    );
    const internals = (
      handover.renderer as unknown as {
        internals: Record<string, { pickProgram: unknown } | null>;
      }
    ).internals;
    expect(internals.labelProgram?.pickProgram).toBeNull();
    expect(internals.edgeLabelProgram?.pickProgram ?? null).toBeNull();
    const nodes = (handover.renderer as unknown as { nodeProgram: { pickProgram: unknown } })
      .nodeProgram;
    expect(nodes.pickProgram).not.toBeNull();
    handover.renderer.kill();
  });
});

describe("a killed renderer", () => {
  it("does nothing when something still holding it refreshes it or moves its camera", () => {
    // Sigma refreshes a moment after a drag ends (a timeout kill() does not clear), and the
    // camera's own listener refreshes the labels; a renderer killed in between must not throw.
    const view = bigView(10);
    const live = { current: { ratioBucket: 0, props: canvasProps(view, { current: null }) } };
    const handover = handOver(view, live.current.props.positions, (graph) =>
      createRenderer(graph, host(), live),
    );
    const renderer = handover.renderer;
    const camera = renderer.getCamera();
    const nodes = renderer.getGraph().nodes();
    renderer.kill();
    expect(renderer.refresh()).toBe(renderer);
    expect(() =>
      renderer.scheduleRefresh({ partialGraph: { nodes }, skipIndexation: true }),
    ).not.toThrow();
    expect(() => camera.setState({ ratio: 0.05 })).not.toThrow();
  });
});

describe("the camera between views", () => {
  it("keeps zoom and centre when a view with other nodes draws in a new canvas", async () => {
    // jsdom has no layout; the stage reports a size so the renderer starts.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    });
    const camera: { current: CameraState | null } = { current: null };
    const handle = createRef<CanvasHandle>();
    const first = render(<SigmaCanvas {...canvasProps(bigView(10), camera)} ref={handle} />);
    await act(async () => {
      handle.current?.zoom(2);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    first.unmount();
    const zoomed = camera.current;
    expect(zoomed?.ratio).toBeCloseTo(0.5, 2);

    // A loaded neighbourhood: more nodes, so the panel mounts a new canvas.
    const second = render(<SigmaCanvas {...canvasProps(bigView(20), camera)} />);
    second.unmount();
    expect(camera.current?.ratio).toBeCloseTo(0.5, 2);
    expect(camera.current?.x).toBeCloseTo(zoomed?.x ?? Number.NaN, 5);
  });
});

describe("the label budget", () => {
  /** A stage of this size in px, as the browser would lay it out. */
  function sizedHost(width: number, height: number): HTMLElement {
    const element = host();
    Object.defineProperty(element, "offsetWidth", { configurable: true, value: width });
    Object.defineProperty(element, "offsetHeight", { configurable: true, value: height });
    return element;
  }

  function shownLabels(renderer: InstanceType<typeof SigmaClass>): number {
    return renderer
      .getGraph()
      .nodes()
      .filter((key) => {
        const data = renderer.getNodeDisplayData(key);
        return data !== undefined && data.labelVisibility !== "hidden";
      }).length;
  }

  it("shows a small panel no more labels than its budget from the first drawing, without zoom", () => {
    vi.useFakeTimers();
    try {
      const view = bigView(10);
      const live: { current: LiveProps } = {
        current: { ratioBucket: 0, props: canvasProps(view, { current: null }) },
      };
      const handover = handOver(view, live.current.props.positions, (graph) =>
        createRenderer(graph, sizedHost(320, 160), live),
      );
      const budget = labelBudgetFor(320, 160);
      expect(budget).toBeLessThan(LABEL_BUDGET);
      expect(live.current.budget).toBe(budget);
      const first = shownLabels(handover.renderer);
      expect(first).toBeGreaterThan(0);
      expect(first).toBeLessThanOrEqual(budget);
      // Still within it once the drawing has settled.
      vi.advanceTimersByTime(1_000);
      expect(shownLabels(handover.renderer)).toBeLessThanOrEqual(budget);
      handover.renderer.kill();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("labels with room, on every frame", () => {
  /** Two labelled nodes on top of each other, one square, and a third far away. */
  function crowdedView(): GraphView {
    const set: GraphSet = {
      nodes: [
        { id: "a1", labels: ["UPS"], properties: { name: "UPS A1" } },
        { id: "a2", labels: ["UPS"], properties: { name: "UPS A2" } },
        { id: "grid", labels: ["Utility"], properties: { name: "Grid" } },
      ],
      edges: [],
      schema: { labels: ["UPS", "Utility"], edgeTypes: [], propertyKeys: {} },
    };
    const model = buildGraphModel([set], { nodeLimit: 10, caption: "" });
    return buildView(model, {
      sizes: nodeSizes(model, ""),
      widths: edgeWidths(model, ""),
      groups: Int32Array.from(model.nodes, (n) => n.label),
      cluster: false,
      open: new Set(),
      clusterCaption: (label) => label,
      unlabelled: "",
      labelShape: (label) => (label === 1 ? "square" : "circle"),
    });
  }

  it("hooks the check into the renderer's choice of labels and draws each node's shape", () => {
    const view = crowdedView();
    const live: { current: LiveProps } = {
      current: { ratioBucket: 0, props: canvasProps(view, { current: null }) },
    };
    const handover = handOver(view, Float32Array.from([0, 0, 0.1, 0, 50, 50]), (graph) => {
      const element = host();
      Object.defineProperty(element, "offsetWidth", { configurable: true, value: 400 });
      Object.defineProperty(element, "offsetHeight", { configurable: true, value: 300 });
      return createRenderer(graph, element, live);
    });
    const renderer = handover.renderer;
    renderer.refresh();
    const labels = (renderer as unknown as { labelRenderer: Record<string, unknown> })
      .labelRenderer;
    // The renderer's own method is wrapped on the instance, not on its class.
    expect(Object.hasOwn(labels, "computeDisplayedNodeLabels")).toBe(true);
    expect(renderer.getNodeDisplayData("2")?.shape).toBe("square");
    expect(renderer.getNodeDisplayData("0")?.shape).toBe("circle");

    // Labels of 40 x 14 px to the right of their node.
    const box = (_: unknown, radius: number) => ({
      minX: radius + 2,
      maxX: radius + 42,
      minY: -7,
      maxY: 7,
    });
    const blocked = collidingLabels(renderer, new Set(["0", "1", "2"]), box, {
      rank: (i) => i,
      shape: (i) => view.nodes[i]?.shape ?? "circle",
    });
    // A1 comes first; A2 lies on it, so its label is left out; the far node keeps its label
    // unless it runs out of the panel.
    expect(blocked).toContain(1);
    expect(blocked).not.toContain(0);
    // The test hook reads the frame from the renderer: every node with the shape it is drawn
    // with.
    expect(drawnFrame(renderer)?.nodes.map((n) => n.shape)).toEqual(["circle", "circle", "square"]);
    renderer.kill();
  });

  it("reads the renderer's display data in place, the same as its copy", () => {
    const view = crowdedView();
    const live: { current: LiveProps } = {
      current: { ratioBucket: 0, props: canvasProps(view, { current: null }) },
    };
    const handover = handOver(view, Float32Array.from([0, 0, 0.1, 0, 50, 50]), (graph) =>
      createRenderer(graph, host(), live),
    );
    const renderer = handover.renderer;
    renderer.refresh();
    const read = displayDataOf(renderer);
    for (const key of ["0", "1", "2"]) {
      expect(read(key)).toEqual(renderer.getNodeDisplayData(key));
      // Not a copy: the renderer's own data, read again without copying.
      expect(read(key)).toBe(read(key));
    }
    expect(read("9")).toBeUndefined();
    // A renderer without that cache (another Sigma) is read through its copies.
    const copy = { x: 1, y: 2 };
    const other = { getNodeDisplayData: (key: string) => (key === "0" ? copy : undefined) };
    const fallback = displayDataOf(other as unknown as typeof renderer);
    expect(fallback("0")).toBe(copy);
    expect(fallback("1")).toBeUndefined();
    renderer.kill();
  });

  it("writes the shown labels as a text that differs for sets of the same size and sum", () => {
    expect(keysStamp(["1", "4"])).not.toBe(keysStamp(["2", "3"]));
    expect(keysStamp(["0", "5", "9"])).not.toBe(keysStamp(["1", "4", "9"]));
    expect(keysStamp(["4", "1"])).toBe(keysStamp(["1", "4"]));
    expect(keysStamp([])).toBe(keysStamp(new Set<string>()));
  });
});

describe("the stamp of what the canvas drew", () => {
  it("counts a redraw once the frame that shows it is drawn, not when it is asked for", () => {
    const frames: (() => void)[] = [];
    const asked: unknown[] = [];
    const renderer = {
      refresh: (opts?: unknown) => {
        asked.push(opts);
        return renderer;
      },
      on: (event: string, listener: () => void) => {
        if (event === "afterRender") frames.push(listener);
        return renderer;
      },
    };
    let count = 0;
    const mark = countRedraws(renderer as unknown as Parameters<typeof countRedraws>[0], () => {
      count += 1;
    });
    const drawFrame = () => {
      for (const frame of frames) frame();
    };
    // A scheduled refresh: the reducers' output is asked for now, the labels come next frame.
    renderer.refresh({ schedule: true });
    expect(asked).toEqual([{ schedule: true }]);
    expect(count).toBe(0);
    drawFrame();
    expect(count).toBe(1);
    // Frames with nothing new leave the count.
    drawFrame();
    expect(count).toBe(1);
    // Several changes before one frame count once; a graph event marks the same way.
    renderer.refresh();
    mark();
    expect(count).toBe(1);
    drawFrame();
    expect(count).toBe(2);
  });

  it("keeps the count of a real renderer until its scheduled frame is drawn", async () => {
    const view = bigView(10);
    const live: { current: LiveProps } = {
      current: { ratioBucket: 0, props: canvasProps(view, { current: null }) },
    };
    const handover = handOver(view, seedPositions(view.nodes.length), (graph) => {
      const element = host();
      Object.defineProperty(element, "offsetWidth", { configurable: true, value: 400 });
      Object.defineProperty(element, "offsetHeight", { configurable: true, value: 300 });
      return createRenderer(graph, element, live);
    });
    const renderer = handover.renderer;
    let count = 0;
    countRedraws(renderer, () => {
      count += 1;
    });
    renderer.scheduleRefresh();
    expect(count).toBe(0);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    expect(count).toBe(1);
    handover.cancel();
    renderer.kill();
  });

  it("changes with a node move, a visibility change, a selection, a redraw and a resize", async () => {
    let width = 400;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: width,
          bottom: 300,
          width,
          height: 300,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => width);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
    const view = bigView(10);
    const base = canvasProps(view, { current: null });
    const handle = createRef<CanvasHandle>();
    const canvas = render(<SigmaCanvas {...base} ref={handle} />);
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    await settle();
    const stamps = [handle.current?.drawnStamp() ?? ""];
    const again = async (props: typeof base) => {
      canvas.rerender(<SigmaCanvas {...props} ref={handle} />);
      await settle();
      stamps.push(handle.current?.drawnStamp() ?? "");
    };
    // Nothing changed: the same stamp.
    await again(base);
    expect(stamps[1]).toBe(stamps[0]);
    // A node moves.
    const positions = Float32Array.from(base.positions);
    positions[0] = (positions[0] ?? 0) + 5;
    const moved = { ...base, positions };
    await again(moved);
    // A node is hidden.
    const visibility = allVisible(view);
    visibility.nodes[1] = 0;
    const hidden = { ...moved, visibility };
    await again(hidden);
    // A node is selected: only the reducer draws it larger, with a bold label. Its label may
    // also come into the shown set; the count of redraws changes either way.
    const selected = { ...hidden, selected: new Set([2]) };
    await again(selected);
    const redraws = (stamp: string | undefined) => stamp?.split("|")[6];
    expect(redraws(stamps[4])).not.toBe(redraws(stamps[3]));
    // Another palette: the same nodes and labels, drawn anew by the reducer only.
    await again({ ...selected, palette: { ...base.palette, text: "#222222" } });
    // The panel grows.
    width = 500;
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    stamps.push(handle.current?.drawnStamp() ?? "");
    canvas.unmount();
    vi.restoreAllMocks();
    expect(stamps[0]).not.toBe("");
    for (let i = 2; i < stamps.length; i++) expect(stamps[i]).not.toBe(stamps[i - 1]);
  });
});
