// Lowers src/styles/breakpointBaseline.json: per file, the spellings of the phone breakpoint other
// than `(width < 48rem)` and `(width >= 48rem)` (owner decision D9 of 18 Dec 2026), and how often
// each stands there. The guard in src/styles/breakpoints.test.ts fails when one grows or a new one
// comes, and asks for this script when one went below its count, so the move to the one spelling
// only goes forward. `npm run breakpoints:baseline` after rewriting a query.
//
// The baseline only shrinks: each entry keeps the lower of its recorded and its current count, and
// an entry that is not recorded stays out. When one grew, nothing is written and the script lists
// the growth and fails; write `(width < 48rem)` instead.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { scanBreakpoints } from "../src/styles/breakpointScan.ts";

const src = resolve(import.meta.dirname, "../src");
const file = resolve(src, "styles/breakpointBaseline.json");
const counts = scanBreakpoints(src);
const recorded = JSON.parse(readFileSync(file, "utf8"));
const grown = Object.entries(counts)
  .filter(([key, count]) => count > (recorded[key] ?? 0))
  .map(([key, count]) => `  ${key}: ${count} (baseline ${recorded[key] ?? 0})`);
if (grown.length > 0) {
  process.stderr.write(
    `These spellings of the phone breakpoint grew; write (width < 48rem) or (width >= 48rem):\n${grown.join("\n")}\n`,
  );
  process.exit(1);
}
const next = Object.fromEntries(
  Object.entries(recorded)
    .map(([key, count]) => [key, Math.min(count, counts[key] ?? 0)])
    .filter(([, count]) => count > 0),
);
writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
const spellings = new Set(Object.keys(next).map((key) => key.slice(key.indexOf(" ") + 1)));
const total = Object.values(next).reduce((sum, count) => sum + count, 0);
process.stdout.write(`${spellings.size} spellings in ${total} places\n`);
