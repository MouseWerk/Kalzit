import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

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
 */

const LIMITS = [5_000, 20_000] as const;
const SAMPLES = Math.max(1, Number(process.env.KALZIT_BENCH_SAMPLES ?? "") || 5);
const OUTPUT = process.env.KALZIT_E2E_OUTPUT || join(import.meta.dirname, "..", ".output");
const ASSERT = process.env.KALZIT_BENCH_ASSERT === "1";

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

for (const limit of LIMITS) {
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

test.afterAll(() => {
  const folder = join(OUTPUT, "bench");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "graph.json"), `${JSON.stringify({ benchmarks }, null, 2)}\n`);
});
