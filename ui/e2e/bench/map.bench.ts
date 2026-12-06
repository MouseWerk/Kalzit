import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * Speed of the map panel (audit finding PANEL-47: it lagged with 2,600 to 7,500 points): the
 * panel alone (bench/map/), 1200 x 720 px, at 2,600, 7,500 and 10,000 places, once with the
 * default bundle distance (12 px) and once with bundling set to 0 px (every place on its own as
 * far as the board allows). Per case:
 *
 * - first draw: from the render call to the first frame that shows the marks;
 * - pan: frame intervals while the mouse drags the map 600 px in 120 small moves (the page asks
 *   for no frames of its own, so every frame interval is one the browser could keep up with);
 * - zoom: frame intervals while the wheel zooms in 16 steps and out again;
 * - hover: from the pointer's move to the frame that shows the tooltip of the mark under it,
 *   over 24 moves across the panel's middle that land on a new mark.
 *
 * Without throttling and with the CPU slowed down four times (a laptop on battery). The numbers
 * are printed and written to `.output/bench/map.json`; `KALZIT_BENCH_ASSERT=1` holds the panel to
 * 60 frames per second while panning and zooming 10,000 places without throttling (p95 frame
 * interval at most 17.5 ms, at most 2 % of frames over 20 ms).
 */

const COUNTS = [2600, 7500, 10_000] as const;
const DISTANCES = [12, 0] as const;
const THROTTLES = [1, 4] as const;
const OUTPUT = process.env.KALZIT_E2E_OUTPUT || join(import.meta.dirname, "..", ".output");
const ASSERT = process.env.KALZIT_BENCH_ASSERT === "1";

interface Frames {
  frames: number;
  fps: number;
  p50: number;
  p95: number;
  max: number;
  /** Share of frames that took longer than 20 ms (a dropped frame at 60 Hz). */
  slow: number;
}

interface Result {
  points: number;
  distance: number;
  throttle: number;
  marks: number;
  firstDraw: number;
  pan: Frames;
  zoom: Frames;
  hover: { moves: number; p50: number; p95: number; max: number };
}

const results: Result[] = [];

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] as number;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function summary(intervals: readonly number[]): Frames {
  const total = intervals.reduce((sum, v) => sum + v, 0);
  return {
    frames: intervals.length,
    fps: round((intervals.length * 1000) / Math.max(total, 1)),
    p50: round(quantile(intervals, 0.5)),
    p95: round(quantile(intervals, 0.95)),
    max: round(Math.max(0, ...intervals)),
    slow: round((100 * intervals.filter((v) => v > 20).length) / Math.max(1, intervals.length)),
  };
}

/** Starts recording frame intervals in the page. */
async function startFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { benchFrames: number[]; benchStop: boolean };
    w.benchFrames = [];
    w.benchStop = false;
    let last = performance.now();
    const tick = (now: number) => {
      w.benchFrames.push(now - last);
      last = now;
      if (!w.benchStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame((now) => {
      last = now;
      requestAnimationFrame(tick);
    });
  });
}

async function stopFrames(page: Page): Promise<number[]> {
  return page.evaluate(async () => {
    const w = window as unknown as { benchFrames: number[]; benchStop: boolean };
    // The frames the last input still causes belong to it.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    w.benchStop = true;
    return w.benchFrames;
  });
}

async function open(page: Page, points: number, distance: number): Promise<number> {
  await page.goto(`/map/index.html?n=${points}&distance=${distance}`);
  await page.waitForFunction(() => window.mapBench?.firstDraw !== null, undefined, {
    timeout: 120_000,
  });
  // The outlines arrive after the marks; measuring starts once they are drawn too.
  await expect(page.getByTestId("map-outlines")).toBeVisible();
  return page.evaluate(() => window.mapBench.firstDraw as number);
}

async function measure(page: Page, points: number, distance: number, throttle: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  try {
    const firstDraw = await open(page, points, distance);
    const marks = await page.evaluate(() => window.mapBench.marks);
    const box = await page.locator(".map__box").boundingBox();
    if (box === null) throw new Error("no map on the page");

    // Pan: press in the top left corner, where the fit leaves room (28 px), and drag.
    await page.mouse.move(box.x + 6, box.y + 6);
    await page.mouse.down();
    await startFrames(page);
    for (let i = 1; i <= 120; i++) {
      await page.mouse.move(box.x + 6 + i * 5, box.y + 6 + i * 2);
    }
    const pan = summary(await stopFrames(page));
    await page.mouse.up();

    // Zoom: the wheel over the middle, in and out again.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await startFrames(page);
    for (let i = 0; i < 16; i++) {
      await page.mouse.wheel(0, i < 8 ? -120 : 120);
    }
    const zoom = summary(await stopFrames(page));

    // Hover: from the move to the frame that shows a tooltip with another place.
    await page.evaluate(() => {
      const w = window as unknown as { benchMove: number; benchShown: string };
      w.benchMove = 0;
      w.benchShown = "";
      window.addEventListener(
        "pointermove",
        (event) => {
          w.benchMove = event.timeStamp;
        },
        { capture: true },
      );
    });
    const latencies: number[] = [];
    const y = box.y + box.height / 2;
    for (let i = 0; i < 400 && latencies.length < 24; i++) {
      const x = box.x + 20 + ((i * 7) % (box.width - 40));
      await page.mouse.move(x, y + ((i * 13) % 120) - 60);
      const latency = await page.evaluate(
        () =>
          new Promise<number | null>((done) => {
            const w = window as unknown as { benchMove: number; benchShown: string };
            const since = w.benchMove;
            const check = (now: number) => {
              const tip = document.querySelector(".readout__tooltip");
              const text = tip?.textContent ?? "";
              if (text !== "" && text !== w.benchShown) {
                w.benchShown = text;
                done(now - since);
              } else if (now - since > 250) {
                done(null);
              } else {
                requestAnimationFrame(check);
              }
            };
            requestAnimationFrame(check);
          }),
      );
      if (latency !== null) latencies.push(latency);
    }
    return {
      points,
      distance,
      throttle,
      marks,
      firstDraw: round(firstDraw),
      pan,
      zoom,
      hover: {
        moves: latencies.length,
        p50: round(quantile(latencies, 0.5)),
        p95: round(quantile(latencies, 0.95)),
        max: round(Math.max(0, ...latencies)),
      },
    } satisfies Result;
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
}

test.describe.configure({ mode: "serial" });

for (const throttle of THROTTLES) {
  for (const distance of DISTANCES) {
    for (const points of COUNTS) {
      test(`${points} places, bundled at ${distance} px, CPU ${throttle}x`, async ({ page }) => {
        const result = await measure(page, points, distance, throttle);
        results.push(result);
        process.stdout.write(`map: ${JSON.stringify(result)}\n`);
        if (ASSERT && throttle === 1 && points === 10_000) {
          expect(result.pan.p95, "pan p95 frame interval (ms)").toBeLessThanOrEqual(17.5);
          expect(result.pan.slow, "pan frames over 20 ms (%)").toBeLessThanOrEqual(2);
          expect(result.zoom.p95, "zoom p95 frame interval (ms)").toBeLessThanOrEqual(17.5);
        }
      });
    }
  }
}

test.afterAll(() => {
  const folder = join(OUTPUT, "bench");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "map.json"), `${JSON.stringify(results, null, 2)}\n`);
});
