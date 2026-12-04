// Lowers src/components/kitBaseline.json: per module, how many kit classes it still writes by
// hand (`className="button button--primary"` instead of `<Button variant="primary">`). The guard
// in src/components/kit.test.ts fails when a module goes above its count, and asks for this
// script when one went below it, so the migration to the kit only moves forward.
// `npm run kit:baseline` after moving a screen to the kit.
//
// The baseline only shrinks: each module keeps the lower of its recorded and its current count,
// and a module that is not recorded stays out. When a module grew, nothing is written and the
// script lists the growth and fails; use the kit's components instead.
//
// `--new-scan` takes the current counts as they are. It is only for a change of the scan itself
// (src/components/kitScan.ts finds more kit classes than before); a pull request that uses it
// says so in its description, and review rejects it for anything else.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { scanRawKitUses } from "../src/components/kitScan.ts";

const src = resolve(import.meta.dirname, "../src");
const file = resolve(src, "components/kitBaseline.json");
const counts = scanRawKitUses(src);
const newScan = process.argv.includes("--new-scan");

let next = counts;
if (!newScan) {
  const recorded = JSON.parse(readFileSync(file, "utf8"));
  const grown = Object.entries(counts)
    .filter(([module, count]) => count > (recorded[module] ?? 0))
    .map(([module, count]) => `  ${module}: ${count} (baseline ${recorded[module] ?? 0})`);
  if (grown.length > 0) {
    process.stderr.write(
      `These modules write more kit classes by hand than their baseline; use the kit's components:\n${grown.join("\n")}\n`,
    );
    process.exit(1);
  }
  next = Object.fromEntries(
    Object.entries(recorded)
      .map(([module, count]) => [module, Math.min(count, counts[module] ?? 0)])
      .filter(([, count]) => count > 0),
  );
}

writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
const total = Object.values(next).reduce((sum, count) => sum + count, 0);
process.stdout.write(`${Object.keys(next).length} modules, ${total} raw kit classes\n`);
