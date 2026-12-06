import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Speed benchmarks (`npm run bench`): `*.bench.ts` under bench/, in Chromium only, one at a time
 * so nothing else shares the CPU. They start the same server as the e2e tests (global setup:
 * KALZIT_E2E_BINARY or a release build) and print their numbers; `KALZIT_BENCH_ASSERT=1` also
 * holds them to their targets. Results go to `.output/bench/` as JSON, one file per benchmark.
 */
const OUTPUT = process.env.KALZIT_E2E_OUTPUT || join(import.meta.dirname, ".output");

export default defineConfig({
  testDir: "./bench",
  testMatch: /\.bench\.ts$/,
  outputDir: join(OUTPUT, "bench-results"),
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 20 * 60_000,
  expect: { timeout: 60_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    locale: "en-US",
    timezoneId: "UTC",
    trace: "off",
    screenshot: "off",
  },
});
