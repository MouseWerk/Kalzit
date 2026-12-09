// Lowers src/styles/cascadeBaseline.json: the ties between two sheets of one cascade layer and
// the restyles of kit elements by areas that were there when the layers came (board KitCss087,
// frame 10). The guard in src/styles/cascade.test.ts fails on anything new and asks for this
// script when an entry went away, so the list only shrinks.
// `npm run cascade:baseline` after resolving a tie or moving a restyle into the kit.
//
// When something new turned up, nothing is written: the script lists it and fails. `--new-scan`
// takes the current findings as they are; it is only for a change of the check itself
// (src/test/cssCascade.ts), and a pull request that uses it says so in its description. What a
// new scan finds that the old one did not is a finding to fix (give the look to one sheet) or
// to drop as a false match of the check, never a new entry to keep: the pull request names each
// such entry and why it stays.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { findRestyles, findTies, restyleKey, tieKey } from "../src/test/cssCascade.ts";

const src = resolve(import.meta.dirname, "../src");
const file = resolve(src, "styles/cascadeBaseline.json");
const ties = findTies(src).map(tieKey).sort();
const restyles = findRestyles(src).map(restyleKey).sort();
const newScan = process.argv.includes("--new-scan");

let next = { ties, restyles };
if (!newScan) {
  const recorded = JSON.parse(readFileSync(file, "utf8"));
  const knownTies = new Set(recorded.ties);
  const knownRestyles = new Set(recorded.restyles);
  const grown = [
    ...ties.filter((key) => !knownTies.has(key)),
    ...restyles.filter((key) => !knownRestyles.has(key)),
  ];
  if (grown.length > 0) {
    process.stderr.write(
      `New ties or restyles; give the look to one sheet instead:\n${grown.map((key) => `  ${key}`).join("\n")}\n`,
    );
    process.exit(1);
  }
  next = {
    ties: recorded.ties.filter((key) => ties.includes(key)),
    restyles: recorded.restyles.filter((key) => restyles.includes(key)),
  };
}

writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
process.stdout.write(`${next.ties.length} ties, ${next.restyles.length} restyles\n`);
