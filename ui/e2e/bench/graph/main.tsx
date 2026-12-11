import "../../../src/styles/index.css";
import { createRoot } from "react-dom/client";
import { DEFERRED_AREAS } from "../../../src/i18n/deferred";
import { loadAllLanguages, loadArea } from "../../../src/i18n/i18n";
import { ForceLayout } from "../../../src/panels/graph/layoutEngine";
import { buildGraphModel, edgeWidths, nodeSizes } from "../../../src/panels/graph/model";
import type { CanvasHost } from "../../../src/panels/graph/SigmaCanvas";
import { generateGraph, SECTION_11 } from "../../../src/panels/graph/test/generate";
import { layoutRequest } from "../../../src/panels/graph/useGraphLayout";
import { buildView } from "../../../src/panels/graph/view";
import { PanelHostContext } from "../../../src/panels/host";
import { getPanel } from "../../../src/panels/registry";
import type { AnyPanelPlugin } from "../../../src/panels/types";

/**
 * The network panel alone, as a dashboard draws it, with the dataset of docs/PLAN.md, section 11
 * (100,000 nodes, 500,000 edges; `?nodes=&edges=` for another size) and the panel's node limit
 * `?limit=` (5,000 by default, 20,000 at most), every node drawn on its own (no grouping by
 * label): what graph.bench.ts measures. In milliseconds
 * from the render call, in `window.graphBench`:
 *
 * - `firstDraw`: the first frame that shows the nodes (where the layout starts them);
 * - `settled`: the frame that shows them where the force layout (in its worker) put them;
 * - `forceIteration`: one iteration of the force layout on the same nodes, on this thread.
 */

declare global {
  interface Window {
    graphBench: {
      firstDraw: number | null;
      settled: number | null;
      forceIteration: number | null;
      visible: number;
    };
    __kalzitTestHooks?: boolean;
  }
}

const params = new URLSearchParams(window.location.search);
const nodeCount = Number(params.get("nodes") ?? SECTION_11.nodes);
const edgeCount = Number(params.get("edges") ?? SECTION_11.edges);
const limit = Number(params.get("limit") ?? "5000");
document.documentElement.dataset.theme = "light";
// The canvas' hooks (SigmaCanvas.tsx) say where a node is drawn; they are asked for before it
// mounts.
window.__kalzitTestHooks = true;
window.graphBench = { firstDraw: null, settled: null, forceIteration: null, visible: 0 };

await loadAllLanguages();
await Promise.all(DEFERRED_AREAS.map(loadArea));
const set = generateGraph(nodeCount, edgeCount, SECTION_11.seed);

// The best connected node is among the drawn ones whatever the limit; the page watches it.
const degree = new Uint32Array(nodeCount);
const count = (id: string) => {
  const at = Number(id.slice(1));
  degree[at] = (degree[at] ?? 0) + 1;
};
for (const e of set.edges) {
  count(e.from);
  count(e.to);
}
let best = 0;
for (let i = 1; i < nodeCount; i++) if ((degree[i] ?? 0) > (degree[best] ?? 0)) best = i;
const watched = `Node ${best}`;

const plugin = getPanel("network") as AnyPanelPlugin;
// Every node on its own: large graphs are otherwise grouped by label (cluster "auto").
const options = plugin.options({ nodeLimit: limit, cluster: "off" });
// The panel's code loads with its first use; that is the network, not the drawing.
await import("../../../src/panels/graph/GraphPanels");
const container = document.getElementById("root") as HTMLElement;
container.style.cssText = "width: 1200px; height: 720px; padding: 16px; box-sizing: border-box";

const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
const canvas = () => document.querySelector<CanvasHost>(".graph__canvas");

const started = performance.now();
// Marks for a performance trace of the page (the browser's performance panel shows them).
performance.mark("graph:render");
createRoot(container).render(
  <PanelHostContext value={{}}>
    <plugin.Panel
      frames={[]}
      graphs={[{ refId: "A", datasourceId: "bench", graph: set }]}
      options={options}
      timeRange={{ from: 0, to: 1 }}
      title="Benchmark"
    />
  </PanelHostContext>,
);

// The first frame with the watched node: the frame after the renderer has it is the one that
// shows it.
while ((canvas()?.kalzitNodePosition?.(watched) ?? null) === null) await frame();
await frame();
window.graphBench.firstDraw = performance.now() - started;
performance.mark("graph:first-draw");
const start = canvas()?.kalzitNodePlace?.(watched) ?? null;

// Settled: the layout's note is gone and the node stands somewhere else.
for (;;) {
  const place = canvas()?.kalzitNodePlace?.(watched) ?? null;
  const moved = place !== null && start !== null && (place.x !== start.x || place.y !== start.y);
  if (moved && document.querySelector(".graph__overlay-note") === null) break;
  await frame();
}
await frame();
const settled = performance.now() - started;

// The force layout's own pace, on the nodes the panel draws.
const model = buildGraphModel([set], { nodeLimit: limit, caption: "" });
const view = buildView(model, {
  sizes: nodeSizes(model, "degree"),
  widths: edgeWidths(model, ""),
  groups: Int32Array.from(model.nodes, (n) => n.label),
  cluster: false,
  open: new Set(),
  clusterCaption: (label) => label,
  unlabelled: "",
});
const request = layoutRequest(view, "force", 1, new Map());
const layout = new ForceLayout(request, request.start);
const iterations = 10;
const before = performance.now();
layout.step(iterations);
window.graphBench = {
  ...window.graphBench,
  settled,
  forceIteration: (performance.now() - before) / iterations,
  visible: view.nodes.length,
};
