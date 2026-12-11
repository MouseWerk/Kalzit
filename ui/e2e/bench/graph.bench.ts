import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, expect, test } from "@playwright/test";

/**
 * Speed of the network panel with the dataset of docs/PLAN.md, section 11 (100,000 nodes,
 * 500,000 edges), 5,000 (the default node limit) and 20,000 (the most) of them drawn: the panel
 * alone (bench/graph/), 1200 x 720 px, with reduced motion as the large graphs draw anyway (the
 * start and the end of the layout). Per case, each sample a fresh page:
 *
 * - first draw: from the render call to the first frame that shows the nodes;
 * - settled: from the render call to the frame that shows the force layout's result;
 * - force iteration: one iteration of the force layout on the drawn nodes.
 *
 * The median of `KALZIT_BENCH_SAMPLES` samples (5) counts; tools/bench/compare.mjs holds it to
 * tools/bench/baseline.json. The numbers are printed and written to `.output/bench/graph.json`;
 * `KALZIT_BENCH_ASSERT=1` also holds the panel to the 0.8.7 target: 20,000 nodes drawn in under
 * one second.
 *
 * `KALZIT_BENCH_GPU=1` (bench.config.ts) measures the first draw on the machine's graphics card
 * instead, apart from the numbers above: warm, the median of SAMPLES pages in one browser after a
 * first page that compiles the renderer's shaders; and the cold start, the median of the first
 * page of SAMPLES fresh browsers, shaders compiled anew. The results go to
 * `.output/bench/graph-gpu.json` (`ui/graph-gpu/...`), which the regression check never reads;
 * the run stops when the browser still draws in software. The 0.8.7 target applies to the warm
 * first draw of 20,000 nodes in this mode.
 */

const LIMITS = [5_000, 20_000] as const;
const SAMPLES = Math.max(1, Number(process.env.KALZIT_BENCH_SAMPLES ?? "") || 5);
const OUTPUT = process.env.KALZIT_E2E_OUTPUT || join(import.meta.dirname, "..", ".output");
const ASSERT = process.env.KALZIT_BENCH_ASSERT === "1";
const GPU = process.env.KALZIT_BENCH_GPU === "1";

interface Sample {
  firstDraw: number;
  settled: number;
  forceIteration: number;
  visible: number;
}

interface Measured {
  median: number;
  samples: number[];
  unit: "ms";
}

const benchmarks: Record<string, Measured> = {};

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 1
      ? (sorted[mid] as number)
      : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  return Math.round(value * 100) / 100;
}

function record(id: string, values: readonly number[]): Measured {
  const measured: Measured = {
    median: median(values),
    samples: values.map((v) => Math.round(v * 100) / 100),
    unit: "ms",
  };
  benchmarks[id] = measured;
  return measured;
}

test.describe.configure({ mode: "serial" });

for (const limit of GPU ? [] : LIMITS) {
  const size = `${limit / 1_000}k`;
  test(`network panel: ${limit} of 100,000 nodes drawn`, async ({ browser }) => {
    const samples: Sample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const context = await browser.newContext({
        reducedMotion: "reduce",
        viewport: { width: 1280, height: 800 },
      });
      try {
        const page = await context.newPage();
        await page.goto(`/graph/index.html?limit=${limit}`);
        await page.waitForFunction(
          () => typeof window.graphBench?.forceIteration === "number",
          undefined,
          {
            timeout: 180_000,
            polling: 250,
          },
        );
        samples.push(await page.evaluate(() => window.graphBench as Sample));
      } finally {
        await context.close();
      }
    }
    expect(samples.every((s) => s.visible === limit)).toBe(true);
    const firstDraw = record(
      `ui/graph/first-draw/${size}`,
      samples.map((s) => s.firstDraw),
    );
    const settled = record(
      `ui/graph/settled/${size}`,
      samples.map((s) => s.settled),
    );
    const iteration = record(
      `ui/graph/force-iteration/${size}`,
      samples.map((s) => s.forceIteration),
    );
    process.stdout.write(
      `graph ${size}: first draw ${firstDraw.median} ms, settled ${settled.median} ms, ` +
        `force iteration ${iteration.median} ms (median of ${SAMPLES})\n`,
    );
    if (ASSERT && limit === 20_000) {
      expect(firstDraw.median, "20,000 nodes drawn (ms)").toBeLessThan(1_000);
    }
  });
}

/** One fresh page of `browser` until its first draw; and what WebGL draws with there. */
async function drawOnce(
  browser: Browser,
  url: string,
): Promise<{ firstDraw: number; renderer: string }> {
  const context = await browser.newContext({
    reducedMotion: "reduce",
    viewport: { width: 1280, height: 800 },
  });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => typeof window.graphBench?.firstDraw === "number", undefined, {
      timeout: 180_000,
      polling: 50,
    });
    const firstDraw = await page.evaluate(() => window.graphBench?.firstDraw as number);
    const renderer = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return String(
        info ? gl?.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
      );
    });
    return { firstDraw, renderer };
  } finally {
    await context.close();
  }
}

for (const limit of GPU ? LIMITS : []) {
  const size = `${limit / 1_000}k`;
  test(`network panel on the graphics card: ${limit} of 100,000 nodes drawn`, async ({
    browser,
    playwright,
  }) => {
    const url = `${test.info().project.use.baseURL}/graph/index.html?limit=${limit}`;
    // Warm: a first page compiles the renderer's shaders, the pages after it are measured.
    const first = await drawOnce(browser, url);
    expect(first.renderer, "WebGL on the graphics card").not.toMatch(
      /swiftshader|llvmpipe|software/i,
    );
    const warm: number[] = [];
    for (let i = 0; i < SAMPLES; i++) warm.push((await drawOnce(browser, url)).firstDraw);
    // Cold: the first page of a fresh browser, which compiles the shaders anew.
    const cold: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const fresh = await playwright.chromium.launch({ channel: "chromium" });
      try {
        cold.push((await drawOnce(fresh, url)).firstDraw);
      } finally {
        await fresh.close();
      }
    }
    const warmDraw = record(`ui/graph-gpu/first-draw/${size}`, warm);
    const coldDraw = record(`ui/graph-gpu/first-draw-cold/${size}`, cold);
    process.stdout.write(
      `graph ${size} on ${first.renderer}: first draw ${warmDraw.median} ms warm, ` +
        `${coldDraw.median} ms cold (median of ${SAMPLES})\n`,
    );
    if (ASSERT && limit === 20_000) {
      expect(warmDraw.median, "20,000 nodes drawn on the graphics card (ms)").toBeLessThan(1_000);
    }
  });
}

test.afterAll(() => {
  const folder = join(OUTPUT, "bench");
  mkdirSync(folder, { recursive: true });
  // The graphics card's numbers in a file of their own: the regression check reads graph.json.
  const file = GPU ? "graph-gpu.json" : "graph.json";
  writeFileSync(join(folder, file), `${JSON.stringify({ benchmarks }, null, 2)}\n`);
});
