import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import type { SweepPage } from "../sweep/pages";
import { baseUrl } from "./api";
import { fixGuardClock } from "./guard-clock";
import type { Known } from "./layout-rules";
import { readRouteSeed } from "./routeSeed";
import { signInOwner } from "./test";

/**
 * What the geometric guards (focus-rings.spec.ts, frames.spec.ts) share: opening a page of the
 * sweep's list (sweep/pages.ts, held against the router) with the records the setup project made
 * (support/routeSeed.ts), and their lists of known violations.
 */

/** A list of known violations next to the spec (`<name>.known.json`). */
export function readKnown(file: string): Known[] {
  return JSON.parse(readFileSync(join(import.meta.dirname, "..", file), "utf8")) as Known[];
}

/**
 * Opens a sweep page at the given width (and height, 900 px unless given), signed in as the owner
 * (English), or in a context of its own for the pages before sign-in, made with `context` (the
 * phone context of the test's own page). Returns the page and a function that closes what it
 * opened.
 */
export async function openSweepPage(
  page: Page,
  browser: Browser,
  one: SweepPage,
  width: number,
  options: { height?: number; context?: BrowserContextOptions } = {},
): Promise<{ opened: Page; close: () => Promise<void> }> {
  const { world, extras } = readRouteSeed();
  const height = options.height ?? 900;
  let opened = page;
  let close = async () => {};
  if (one.signedOut === true) {
    const context = await browser.newContext({
      ...options.context,
      baseURL: baseUrl(),
      locale: "en-US",
      reducedMotion: "reduce",
      viewport: { width, height },
    });
    await fixGuardClock(context);
    opened = await context.newPage();
    close = () => context.close();
  } else {
    await page.setViewportSize({ width, height });
    await signInOwner(page, "en");
  }
  await one.prepare?.(opened, world);
  await opened.goto(one.path(world, extras));
  await one.ready(opened, world, "en");
  return { opened, close };
}

/**
 * Lazy parts and fonts in, two frames drawn. The wait for a quiet network is short: a page that
 * polls or streams never goes quiet, and the checks call this many times per page.
 */
export const SETTLE_NETWORK_MS = 2_000;
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: SETTLE_NETWORK_MS }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}
