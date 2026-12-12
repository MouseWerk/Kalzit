// Lowers src/components/rawBaseline.json: per module and kind, how many raw controls it still
// writes outside the kit (`<button>`, `<input>`, `<textarea>`, `role="dialog"`, `role="menu"`,
// `role="listbox"`). The guard in src/components/rawElements.test.ts fails when a module goes
// above a count, and asks for this script when one went below it, so the migration to the kit
// only moves forward. `npm run raw:baseline` after moving a screen to the kit.
//
// The baseline only shrinks: each module and kind keeps the lower of its recorded and its current
// count, and a module that is not recorded stays out. When a module grew, nothing is written and
// the script lists the growth and fails; use the kit's components instead.
//
// `--new-scan` takes the current counts as they are. It is only for a change of the scan itself
// (src/components/rawScan.ts finds more than before); a pull request that uses it says so in its
// description, and review rejects it for anything else.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { grownAgainst, RAW_KINDS, scanRawElements } from "../src/components/rawScan.ts";

const src = resolve(import.meta.dirname, "../src");
const file = resolve(src, "components/rawBaseline.json");
const counts = scanRawElements(src);
const newScan = process.argv.includes("--new-scan");

let next = counts;
if (!newScan) {
  const recorded = JSON.parse(readFileSync(file, "utf8"));
  const grown = grownAgainst(counts, recorded);
  if (grown.length > 0) {
    process.stderr.write(
      `These modules write more raw controls than their baseline; use the kit's components:\n  ${grown.join("\n  ")}\n`,
    );
    process.exit(1);
  }
  next = {};
  for (const [module, byKind] of Object.entries(recorded)) {
    const kept = {};
    for (const kind of RAW_KINDS) {
      const count = Math.min(byKind[kind] ?? 0, counts[module]?.[kind] ?? 0);
      if (count > 0) {
        kept[kind] = count;
      }
    }
    if (Object.keys(kept).length > 0) {
      next[module] = kept;
    }
  }
}

writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
const total = Object.values(next)
  .flatMap((byKind) => Object.values(byKind))
  .reduce((sum, count) => sum + count, 0);
process.stdout.write(`${Object.keys(next).length} modules, ${total} raw controls\n`);
