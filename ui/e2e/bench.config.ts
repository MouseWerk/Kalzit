import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Speed benchmarks (`npm run bench`): `*.bench.ts` under bench/, in Chromium only, one at a time
 * so nothing else shares the CPU. They open pages of their own (bench/vite.config.ts: the panel
 * under test alone, built for production with the app's React Compiler) and need no Kalzit
 * server; they print their numbers, and `KALZIT_BENCH_ASSERT=1` also holds them to their targets.
 * Results go to `.output/bench/` as JSON, one file per benchmark. The pages are served on
 * `KALZIT_BENCH_PORT` (4318 by default; never 3000).
 */
const OUTPUT = process.env.KALZIT_E2E_OUTPUT || join(import.meta.dirname, ".output");
const PORT = Number(process.env.KALZIT_BENCH_PORT ?? "") || 4318;
const CONFIG = "--config e2e/bench/vite.config.ts";

export default defineConfig({
  testDir: "./bench",
  testMatch: /\.bench\.ts$/,
  outputDir: join(OUTPUT, "bench-results"),
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 20 * 60_000,
  expect: { timeout: 60_000 },
  reporter: [["list"]],
  webServer: {
    command: `npx vite build ${CONFIG} && npx vite preview ${CONFIG} --port ${PORT} --strictPort --host 127.0.0.1`,
    cwd: join(import.meta.dirname, ".."),
    url: `http://127.0.0.1:${PORT}/map/index.html`,
    timeout: 180_000,
    reuseExistingServer: false,
  },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: "en-US",
    timezoneId: "UTC",
    trace: "off",
    screenshot: "off",
  },
});
