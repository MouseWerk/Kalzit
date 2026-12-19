import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Finds how the source spells the phone breakpoint (breakpoints.test.ts). Owner decision of 18 Dec
 * 2026 (docs/quality/ui/mobile-2026-12/decisions.md, D9): one breakpoint, one spelling. A phone is
 * `(width < 48rem)`, its counterpart `(width >= 48rem)`; at exactly 768 px a tablet is not a
 * phone. Every other spelling of 48rem in a media or container query, in CSS or in a query string
 * in code (`matchMedia`), is counted per file. Plain Node, so the baseline can be lowered with
 * `npm run breakpoints:baseline` (scripts/breakpoint-baseline.mjs) after a fix.
 */

/** The two spellings D9 allows. */
export const BREAKPOINT_SPELLINGS: readonly string[] = ["(width < 48rem)", "(width >= 48rem)"];

/**
 * A width condition at the phone breakpoint, in any spelling: 48rem, 768px and the 47.99rem or
 * 767px written to dodge the overlap, with `min-`/`max-` or a range, negated or not.
 */
const CONDITION =
  /(?:\bnot\s+)?\(\s*(?:min-width|max-width|width)\s*(?::|<=|>=|<|>)\s*(?:48rem|47\.99rem|768px|767px)\s*\)/gi;

/** Where a condition counts: inside the head of an `@media` or `@container` rule. */
const AT_RULE = /@(?:media|container)\b[^{;]*/g;

/** The spellings of the breakpoint in one file's text, each as written (whitespace folded). */
export function breakpointSpellings(text: string, kind: "css" | "code"): string[] {
  const heads = kind === "css" ? [...text.matchAll(AT_RULE)].map(([head]) => head) : [text];
  return heads.flatMap((head) =>
    [...head.matchAll(CONDITION)].map(([found]) => found.replace(/\s+/g, " ").toLowerCase()),
  );
}

/** The spellings D9 does not allow, as found in one file's text. */
export function wrongSpellings(text: string, kind: "css" | "code"): string[] {
  return breakpointSpellings(text, kind).filter(
    (spelling) => !BREAKPOINT_SPELLINGS.includes(spelling),
  );
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return files(path);
    }
    return /\.(css|ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/**
 * Per file and spelling (`<file> <spelling>`), how often a spelling other than D9's stands in
 * the source under `src`. This module and its test describe the spellings and are left out.
 */
export function scanBreakpoints(src: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const path of files(src)) {
    const name = relative(src, path).replaceAll("\\", "/");
    if (name === "styles/breakpointScan.ts") continue;
    const kind = name.endsWith(".css") ? "css" : "code";
    for (const spelling of wrongSpellings(readFileSync(path, "utf8"), kind)) {
      const key = `${name} ${spelling}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}
