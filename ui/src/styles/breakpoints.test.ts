import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { grownAgainst, MAIN_BASE, onMain } from "../test/mainBase";
import baseline from "./breakpointBaseline.json";
import { BREAKPOINT_SPELLINGS, scanBreakpoints, wrongSpellings } from "./breakpointScan";

/**
 * One phone breakpoint, one spelling (owner decision D9 of 18 Dec 2026,
 * docs/quality/ui/mobile-2026-12/decisions.md): `(width < 48rem)` for a phone and
 * `(width >= 48rem)` for the rest, in CSS and in query strings in code. The spellings that stood
 * in the source that day are the baseline (breakpointBaseline.json, per file and spelling); it
 * may only shrink, as the kit's baseline (src/components/kit.test.ts): no file gets a new or one
 * more, and a rewritten one leaves the baseline with `npm run breakpoints:baseline`.
 */

const SRC = resolve(import.meta.dirname, "..");

describe("the phone breakpoint's spelling", () => {
  it("allows the one spelling, for a phone and for the rest", () => {
    expect(BREAKPOINT_SPELLINGS).toEqual(["(width < 48rem)", "(width >= 48rem)"]);
    expect(wrongSpellings("@media (width < 48rem) { .a { b: c } }", "css")).toEqual([]);
    expect(wrongSpellings("@media screen and (width >= 48rem) { .a { b: c } }", "css")).toEqual([]);
    expect(wrongSpellings("@container frame (width < 48rem) { .a { b: c } }", "css")).toEqual([]);
    expect(wrongSpellings('const PHONE = "(width < 48rem)";', "code")).toEqual([]);
  });

  it("refuses every other spelling of 48rem, in CSS and in code", () => {
    const css = [
      "@media (max-width: 48rem) { .a { b: c } }",
      "@media screen and (width > 48rem) { .a { b: c } }",
      "@media not (max-width: 48rem) { .a { b: c } }",
      "@media screen and (width <= 48rem) { .a { b: c } }",
      "@media (min-width: 48rem) { .a { b: c } }",
      "@media (max-width: 47.99rem) { .a { b: c } }",
      "@media (max-width: 768px) { .a { b: c } }",
      "@container graph (max-width: 48rem) { .a { b: c } }",
    ].join("\n");
    expect(wrongSpellings(css, "css")).toEqual([
      "(max-width: 48rem)",
      "(width > 48rem)",
      "not (max-width: 48rem)",
      "(width <= 48rem)",
      "(min-width: 48rem)",
      "(max-width: 47.99rem)",
      "(max-width: 768px)",
      "(max-width: 48rem)",
    ]);
    expect(wrongSpellings('export const WIDE_QUERY = "(width > 48rem)";', "code")).toEqual([
      "(width > 48rem)",
    ]);
  });

  it("counts CSS only in media and container queries, not in a declaration", () => {
    expect(wrongSpellings(".a { max-width: 48rem; width: calc(100% - 48rem) }", "css")).toEqual([]);
  });

  const counts = scanBreakpoints(SRC);
  const recorded: Record<string, number> = baseline;

  it("does not grow: no file spells the breakpoint another way more often than its baseline", () => {
    const grown = Object.entries(counts)
      .filter(([key, count]) => count > (recorded[key] ?? 0))
      .map(([key, count]) => `${key}: ${count} (baseline ${recorded[key] ?? 0})`);
    expect(grown, "Write (width < 48rem), or (width >= 48rem) for the rest").toEqual([]);
  });

  it("keeps the baseline tight, so a rewritten query cannot slide back", () => {
    const shrunk = Object.entries(recorded)
      .filter(([key, count]) => (counts[key] ?? 0) < count)
      .map(([key, count]) => `${key}: ${counts[key] ?? 0} (baseline ${count})`);
    expect(shrunk, "Run `npm run breakpoints:baseline` to lower these counts").toEqual([]);
  });

  it("cannot be raised against main's baseline", (context) => {
    const main = onMain("ui/src/styles/breakpointBaseline.json");
    const scan = onMain("ui/src/styles/breakpointScan.ts");
    for (const one of [main, scan]) {
      if (typeof one !== "string") {
        if (one.fail) {
          expect.fail(one.reason);
        }
        context.skip(one.reason);
        return;
      }
    }
    // A changed scan counts differently; its own review sets the new baseline.
    if (scan !== readFileSync(resolve(import.meta.dirname, "breakpointScan.ts"), "utf8")) {
      context.skip(`Not checked: the scan differs from ${MAIN_BASE}'s.`);
      return;
    }
    expect(
      grownAgainst(recorded, JSON.parse(main as string) as Record<string, number>),
      `The baseline may only shrink against ${MAIN_BASE}`,
    ).toEqual([]);
  });
});
