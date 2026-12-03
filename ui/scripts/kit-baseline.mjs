// Writes src/components/kitBaseline.json: per module, how many kit classes it still writes by
// hand (`className="button button--primary"` instead of `<Button variant="primary">`). The guard
// in src/components/kit.test.ts fails when a module goes above its count, and asks for this
// script when one went below it, so the migration to the kit only moves forward.
// `npm run kit:baseline` after moving a screen to the kit.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { scanRawKitUses } from "../src/components/kitScan.ts";

const src = resolve(import.meta.dirname, "../src");
const counts = scanRawKitUses(src);
writeFileSync(resolve(src, "components/kitBaseline.json"), `${JSON.stringify(counts, null, 2)}\n`);
const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
process.stdout.write(`${Object.keys(counts).length} modules, ${total} raw kit classes\n`);
