import type { Category, KnownGlitch } from "./glitches";

/**
 * Which sentinel categories fail a test. All start as reports (e2e/.output/glitches.json and
 * glitches.md). A category may gate only once its known findings below are gone (fixed, and the
 * entries removed); a unit test holds that (glitches.test.ts). From then on a new finding of it
 * fails the test that caused it, unless the test declares it with `glitches.allow` and a reason.
 */
export const GATING: Readonly<Record<Category, boolean>> = {
  "layout-shift": false,
  "long-frame": false,
  "focus-lost": false,
  "scroll-jump": false,
  "error-toast": false,
  "duplicate-request": false,
};

/**
 * The findings on main when the sentinels came (docs/quality/ui/sentinels.md), by key. The report
 * marks them as known, so a new finding stands out; an entry leaves the list with its fix.
 */
export const KNOWN_GLITCHES: readonly KnownGlitch[] = [];
