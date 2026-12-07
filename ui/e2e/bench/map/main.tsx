import "../../../src/styles/index.css";
import { createRoot } from "react-dom/client";
import type { Frame } from "../../../src/api/generated/shapes";
import { DEFERRED_AREAS } from "../../../src/i18n/deferred";
import { loadAllLanguages, loadArea } from "../../../src/i18n/i18n";
import { PanelHostContext } from "../../../src/panels/host";
import { MapEndpointsContext, NO_MAP_IMAGES } from "../../../src/panels/map/source";
import { getPanel } from "../../../src/panels/registry";
import type { AnyPanelPlugin } from "../../../src/panels/types";

/**
 * The map panel alone, as a dashboard draws it, with `n` generated places (`?n=7500&distance=12`):
 * what map.bench.ts measures. The places are the same for the same `n` (a fixed seed), spread
 * over the inhabited latitudes with a denser band over Europe and North America, as sales or
 * sensor data are. `window.mapBench.firstDraw` is the time from the render call to the first frame
 * that shows marks, in milliseconds.
 */

declare global {
  interface Window {
    mapBench: { firstDraw: number | null; marks: number };
  }
}

const params = new URLSearchParams(window.location.search);
const n = Number(params.get("n") ?? "2600");
const distance = params.get("distance");
document.documentElement.dataset.theme = params.get("theme") ?? "light";

/** A small fixed-seed generator: the same places on every run. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function places(count: number): Frame {
  const next = random(20261206);
  const names: string[] = [];
  const lats: number[] = [];
  const lons: number[] = [];
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const dense = next() < 0.6;
    // Dense: Europe and North America; the rest anywhere between 50 S and 65 N.
    const [lat, lon] = dense
      ? next() < 0.5
        ? [36 + next() * 22, -10 + next() * 40]
        : [28 + next() * 20, -122 + next() * 50]
      : [-50 + next() * 115, -170 + next() * 340];
    names.push(`Ort ${i + 1}`);
    lats.push(Math.round(lat * 1e4) / 1e4);
    lons.push(Math.round(lon * 1e4) / 1e4);
    values.push(Math.round(next() * 10_000));
  }
  return {
    fields: [
      { name: "ort", type: "string", values: names },
      { name: "lat", type: "number", values: lats },
      { name: "lon", type: "number", values: lons },
      { name: "umsatz", type: "number", values: values },
    ],
  } as unknown as Frame;
}

window.mapBench = { firstDraw: null, marks: 0 };

/** Marks on the panel: SVG circles (before the canvas) or the canvas's own count. */
function marks(): number {
  const canvas = document.querySelector<HTMLElement>("[data-testid='map-points']");
  if (canvas !== null) return Number(canvas.dataset.marks ?? "0");
  return document.querySelectorAll(".map__dot").length;
}

await loadAllLanguages();
await Promise.all(DEFERRED_AREAS.map(loadArea));
const frame = places(n);
const plugin = getPanel("map") as AnyPanelPlugin;
const options = plugin.options({
  layers: [{ kind: "points", valueField: "umsatz" }],
  ...(distance === null ? {} : { clusterDistance: Number(distance) }),
});
const container = document.getElementById("root") as HTMLElement;
container.style.cssText = "width: 1200px; height: 720px; padding: 16px; box-sizing: border-box";
const started = performance.now();
createRoot(container).render(
  <PanelHostContext value={{}}>
    <MapEndpointsContext value={NO_MAP_IMAGES}>
      <plugin.Panel
        frames={[frame]}
        options={options}
        timeRange={{ from: 0, to: 1 }}
        title="Benchmark"
      />
    </MapEndpointsContext>
  </PanelHostContext>,
);
const watch = () => {
  const count = marks();
  if (count > 0) {
    // The frame after the marks are in the document is the one that shows them.
    requestAnimationFrame(() => {
      window.mapBench = { firstDraw: performance.now() - started, marks: count };
    });
    return;
  }
  requestAnimationFrame(watch);
};
requestAnimationFrame(watch);
