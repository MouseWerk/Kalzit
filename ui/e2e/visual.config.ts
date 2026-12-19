import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { baselineDir } from "./visual/baselines";
import { KIT_WIDTHS, kitProject } from "./visual/kitGallery";
import { VISUAL_NOW } from "./visual/stage";
import { COMPARISON, screensAt, WIDTHS } from "./visual/variants";

/**
 * The visual comparison (`npm run visual`): every screen in light and dark at each width of
 * visual/variants.ts, compared pixel by pixel with the approved baselines (visual/baselines.ts:
 * the commit of Kalzit-dev/kalzit-visual that visual/baselines.lock names).
 * `npm run visual:update` writes the baselines of the screens that changed; nothing else does.
 *
 * Baselines are made on Linux with Chromium only: fonts are drawn differently on Windows and
 * macOS, so the comparison runs on Linux (CI: the Linux e2e job and tools/local-ci/linux.sh) and
 * skips elsewhere. The same global setup as the e2e tests starts the real binary on a fresh data
 * directory; the fixture data lies around a fixed moment, the pages run on a clock fixed to it,
 * and the seed uses fixed names, so every run shows the same pages (docs/process.md, "Visual
 * comparison").
 */
process.env.KALZIT_E2E_FIXTURE_NOW = String(VISUAL_NOW);
process.env.KALZIT_E2E_STABLE_NAMES = "1";
process.env.KALZIT_E2E_SERVER_LOG = "visual-server.log";

const OUTPUT = join(import.meta.dirname, ".output");
const CI = process.env.CI !== undefined && process.env.CI !== "";

/** How pictures are taken and compared (COMPARISON in visual/variants.ts holds the threshold). */
const SCREENSHOT = {
  ...COMPARISON,
  animations: "disabled",
  caret: "hide",
  scale: "css",
} as const;

export default defineConfig({
  testDir: "./visual",
  testMatch: /\.visual\.ts$/,
  outputDir: join(OUTPUT, "visual-results"),
  // The approved baselines: the locked commit of their repository, or a checkout for an update.
  snapshotPathTemplate: join(baselineDir(), "{arg}{ext}"),
  globalSetup: "./visual/global-setup.ts",
  fullyParallel: true,
  forbidOnly: CI,
  retries: 0,
  workers: Number(process.env.KALZIT_VISUAL_WORKERS ?? (CI ? 3 : 4)),
  timeout: 120_000,
  // A baseline is never written by a failing run: only `npm run visual:update` writes them.
  updateSnapshots: "none",
  expect: { timeout: 15_000, toHaveScreenshot: SCREENSHOT, toMatchSnapshot: COMPARISON },
  reporter: [
    ["list"],
    ["html", { outputFolder: join(OUTPUT, "visual-report"), open: "never" }],
    ["./visual/summary.ts"],
    ...(CI ? [["./support/exit-guard.ts"] as [string]] : []),
  ],
  use: {
    ...devices["Desktop Chrome"],
    locale: "en-US",
    timezoneId: "UTC",
    contextOptions: { reducedMotion: "reduce" },
    // Grayscale text everywhere: Chromium draws text with colored subpixel edges on some layers
    // and in gray on others, by compositing decisions that vary between runs. One color profile
    // and no font hinting, so other Linux machines draw the same pixels.
    launchOptions: {
      args: ["--disable-lcd-text", "--force-color-profile=srgb", "--font-render-hinting=none"],
    },
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "setup",
      testMatch: /setup\.visual\.ts$/,
      use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
    },
    ...WIDTHS.map((width) => ({
      name: width.name,
      dependencies: ["setup"],
      testMatch: /screens\.visual\.ts$/,
      grep: screensAt(width),
      use: {
        viewport: { width: width.width, height: width.height },
        deviceScaleFactor: width.scale,
        isMobile: width.phone === true,
        hasTouch: width.phone === true,
      },
      expect: {
        timeout: 15_000,
        toMatchSnapshot: COMPARISON,
        toHaveScreenshot: {
          ...SCREENSHOT,
          scale: width.scale === 2 ? ("device" as const) : ("css" as const),
        },
      },
    })),
    // The kit gallery (visual/kitGallery.ts): three widths, the project name says which.
    ...KIT_WIDTHS.map((width) => ({
      name: kitProject(width),
      dependencies: ["setup"],
      testMatch: /kitGallery\.visual\.ts$/,
      use: {
        viewport: { width: width.width, height: width.height },
        deviceScaleFactor: width.scale,
        isMobile: false,
      },
      expect: {
        timeout: 15_000,
        toMatchSnapshot: COMPARISON,
        toHaveScreenshot: {
          ...SCREENSHOT,
          scale: width.scale === 2 ? ("device" as const) : ("css" as const),
        },
      },
    })),
  ],
});
