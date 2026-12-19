#!/usr/bin/env node
/**
 * Updates a list of known violations (`e2e/<spec>.known.json`) from a Playwright run of its spec:
 * the ratchet's messages ("new: ..." and "fixed, remove it from ...", support/layout-rules.ts)
 * are read from the run's JSON report, new entries are added with a reason, fixed ones removed,
 * and the list is written sorted. Used to seed a list when a rule comes and after a fix; the
 * review decides whether an added entry may stay (README.md, "The ratchet").
 *
 *   PLAYWRIGHT_JSON_OUTPUT_NAME=run.json npx playwright test -c e2e/playwright.config.ts \
 *     --reporter=list,json e2e/focus-rings.spec.ts
 *   node e2e/tools/reseed-known.mjs run.json e2e/focus-rings.known.json "seed 2026-12-15 (TG-1)"
 *
 * Only the entries of tests that ran are touched; a test that did not run keeps its entries.
 *
 * Options, after the three arguments:
 * - `--by-element`: the list is keyed by rule and element (phone-rules.known.json,
 *   `ratchetByElement`): a "new" line adds an entry only when no entry has its rule and element
 *   yet (the first page and width in order becomes its witness), after the "fixed" lines went.
 * - `--rules=<a,b>` / `--skip-rules=<a,b>`: take only the lines of these rules, or all but these.
 *   glitch-rules.spec.ts reports the glitch rules and the phone rules in one message, each
 *   list's lines by their own rules:
 *
 *   node e2e/tools/reseed-known.mjs run.json e2e/glitch-rules.known.json "seed ..." \
 *     --skip-rules=page-overflow-x,tabs-cut,tap-target,field-zoom,table-sideways
 *   node e2e/tools/reseed-known.mjs run.json e2e/phone-rules.known.json "seed ..." --by-element \
 *     --rules=page-overflow-x,tabs-cut,tap-target,field-zoom,table-sideways
 */
import { readFileSync, writeFileSync } from "node:fs";

const [report, list, prefix, ...flags] = process.argv.slice(2);
if (report === undefined || list === undefined || prefix === undefined) {
  process.stderr.write(
    "usage: reseed-known.mjs <report.json> <list.json> <reason prefix> [--by-element] [--rules=a,b] [--skip-rules=a,b]\n",
  );
  process.exit(2);
}
const byElement = flags.includes("--by-element");
// Rules of the phone list keyed by page and width even there (PAGE_KEYED_RULES, layout-rules.ts).
const PAGE_KEYED = new Set(["page-overflow-x"]);
const ruleList = (name) => {
  const flag = flags.find((one) => one.startsWith(`--${name}=`));
  return flag === undefined ? null : new Set(flag.slice(name.length + 3).split(","));
};
const only = ruleList("rules");
const skip = ruleList("skip-rules");
const taken = (rule) => (only === null || only.has(rule)) && (skip === null || !skip.has(rule));

// biome-ignore lint/suspicious/noControlCharactersInRegex: the colour codes of the terminal
const ansi = /\u001b\[[0-9;]*m/g;
/** nameOf in the rules: `tag.class` or `parent > tag.class`, never a space inside a part. */
const NEW = /^new: (.+) @(\d+) ([a-z-]+) (\S+(?: > \S+)?) \((.*?)\): (.*)$/;
const FIXED = /^fixed, remove it from \S+: (.+) @(\d+) ([a-z-]+) (\S+(?: > \S+)?)$/;

const messages = [];
const walk = (node) => {
  if (Array.isArray(node)) {
    for (const one of node) walk(one);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "message" && typeof value === "string") messages.push(value);
      else walk(value);
    }
  }
};
walk(JSON.parse(readFileSync(report, "utf8")));

const keyOf = (one) => `${one.page} @${one.width} ${one.rule} ${one.element}`;
const elementOf = (one) => `${one.rule} ${one.element}`;
const known = JSON.parse(readFileSync(list, "utf8"));
const byKey = new Map(known.map((entry) => [keyOf(entry), entry]));
const fresh = [];
const gone = [];
for (const message of messages) {
  for (const raw of message.replace(ansi, "").split("\n")) {
    // The first line of a failure carries the error's name.
    const line = raw.trim().replace(/^Error: /, "");
    const isNew = NEW.exec(line);
    if (isNew !== null) {
      const [, page, width, rule, element, where, detail] = isNew;
      if (taken(rule)) {
        fresh.push({
          page,
          width: Number(width),
          rule,
          element,
          reason: `${prefix}; ${detail} (${where})`,
        });
      }
      continue;
    }
    const isGone = FIXED.exec(line);
    if (isGone !== null) {
      const [, page, width, rule, element] = isGone;
      if (taken(rule)) gone.push({ page, width: Number(width), rule, element });
    }
  }
}
let added = 0;
let removed = 0;
for (const entry of gone) {
  if (byKey.delete(keyOf(entry))) removed += 1;
}
const listed = new Set([...byKey.values()].map(elementOf));
fresh.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
for (const entry of fresh) {
  const perElement = byElement && !PAGE_KEYED.has(entry.rule);
  if (byKey.has(keyOf(entry)) || (perElement && listed.has(elementOf(entry)))) continue;
  byKey.set(keyOf(entry), entry);
  listed.add(elementOf(entry));
  added += 1;
}
const sorted = [...byKey.values()].sort((a, b) =>
  keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0,
);
writeFileSync(list, `${JSON.stringify(sorted, null, 2)}\n`);
process.stdout.write(`${list}: ${added} added, ${removed} removed, ${sorted.length} entries\n`);
