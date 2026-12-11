#!/usr/bin/env node
// Holds the graph benchmarks (server/benches/graph, ui/e2e/bench/graph.bench.ts) to their
// baseline (tools/bench/baseline.json) and fails when one got slower. See tools/bench/README.md.
//
//   node tools/bench/compare.mjs [--criterion DIR] [--ui FILE]... [--platform windows|linux]
//                                [--baseline FILE] [--report FILE] [--partial] [--update [--drop]]
//
//   --criterion DIR  criterion's results (<CARGO_TARGET_DIR>/criterion): the median of each
//                    benchmark's samples, as `server/<group>/<name>`
//   --ui FILE        a benchmark file of the UI (`{ "benchmarks": { id: { median, samples } } }`)
//   --platform       the baseline's platform (default: this one); the baseline holds one set of
//                    numbers per platform, measured on the machine the local CI runs on
//   --report FILE    writes the comparison as JSON
//   --partial        a run of some benchmarks only: the missing ones do not fail
//   --update         writes the measured medians into the baseline of --platform (which it
//                    needs) instead of comparing (after a deliberate change of speed, in the same
//                    pull request). A benchmark of that baseline the results lack stops it, unless
//                    --partial (it keeps its old value) or --drop (it is removed) says so
//
// A benchmark fails when its median is more than `threshold` (a share) above its baseline and
// more than its noise floor (`floorMs`, by id prefix) in milliseconds: a few slow samples do not
// move a median, and the floor keeps timer and frame granularity (16.7 ms in the browser) from
// failing fast benchmarks. A benchmark of the baseline that did not run fails too (unless
// --partial); a new one is listed and needs `--update`. `targets` are the plan's goals (such as
// 20,000 nodes drawn in under a second): shown, never failing.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const options = { ui: [], partial: false, update: false, drop: false };
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const value = () => {
    const next = args[++i];
    if (next === undefined) throw new Error(`${arg} needs a value`);
    return next;
  };
  switch (arg) {
    case "--criterion":
      options.criterion = value();
      break;
    case "--ui":
      options.ui.push(value());
      break;
    case "--platform":
      options.platform = value();
      break;
    case "--baseline":
      options.baseline = value();
      break;
    case "--report":
      options.report = value();
      break;
    case "--partial":
      options.partial = true;
      break;
    case "--update":
      options.update = true;
      break;
    case "--drop":
      options.drop = true;
      break;
    default:
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
  }
}
const platform = options.platform ?? (process.platform === "win32" ? "windows" : "linux");
const baselineFile = options.baseline ?? join(import.meta.dirname, "baseline.json");

const round = (ms) => Math.round(ms * 100) / 100;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Every `new/` result under criterion's folder: its id and the time of each sample in ms. */
function readCriterion(dir) {
  const found = {};
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (!statSync(path).isDirectory()) continue;
      if (name === "new" && existsSync(join(path, "benchmark.json"))) {
        const { full_id: id } = JSON.parse(readFileSync(join(path, "benchmark.json"), "utf8"));
        const { iters, times } = JSON.parse(readFileSync(join(path, "sample.json"), "utf8"));
        const samples = times.map((t, k) => t / iters[k] / 1e6);
        found[`server/${id}`] = { median: round(median(samples)), samples: samples.map(round), unit: "ms" };
      } else if (name !== "base" && name !== "change" && name !== "report") {
        walk(path);
      }
    }
  };
  walk(dir);
  return found;
}

const measured = {};
if (options.criterion !== undefined) Object.assign(measured, readCriterion(options.criterion));
for (const file of options.ui) Object.assign(measured, JSON.parse(readFileSync(file, "utf8")).benchmarks);
if (Object.keys(measured).length === 0) {
  console.error("no benchmark results found (--criterion, --ui)");
  process.exit(2);
}

const baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
baseline.platforms ??= {};

if (options.update) {
  if (options.platform === undefined) {
    console.error("--update needs --platform: the baseline of the machine the results come from");
    process.exit(2);
  }
  const before = baseline.platforms[platform] ?? {};
  const lacking = Object.keys(before).filter((id) => measured[id] === undefined);
  if (lacking.length > 0 && !options.partial && !options.drop) {
    console.error(
      `the results lack ${lacking.join(", ")}; --partial keeps their baseline, --drop removes them`,
    );
    process.exit(2);
  }
  const own = { ...(options.partial ? before : {}) };
  for (const [id, m] of Object.entries(measured)) own[id] = { median: m.median };
  baseline.platforms[platform] = Object.fromEntries(Object.entries(own).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`baseline for ${platform}: ${Object.keys(measured).length} benchmarks written to ${baselineFile}`);
  process.exit(0);
}

const threshold = baseline.threshold;
const floor = (id) => {
  const prefix = Object.keys(baseline.floorMs)
    .filter((p) => id.startsWith(p))
    .sort((a, b) => b.length - a.length)[0];
  return prefix === undefined ? 0 : baseline.floorMs[prefix];
};
const base = baseline.platforms[platform] ?? {};
const rows = [];
for (const id of [...new Set([...Object.keys(base), ...Object.keys(measured)])].sort()) {
  const was = base[id]?.median;
  const now = measured[id]?.median;
  let verdict;
  if (now === undefined) verdict = options.partial ? "not run" : "MISSING";
  else if (was === undefined) verdict = "new";
  else if (now > was * (1 + threshold) && now - was > floor(id)) verdict = "SLOWER";
  else if (now < was * (1 - threshold) && was - now > floor(id)) verdict = "faster";
  else verdict = "ok";
  const target = baseline.targets?.[id];
  rows.push({
    id,
    baseline: was ?? null,
    median: now === undefined ? null : round(now),
    change: was !== undefined && now !== undefined ? round(((now - was) / was) * 100) : null,
    verdict,
    target: target ?? null,
    targetMet: target !== undefined && now !== undefined ? now < target : null,
  });
}

const pad = (text, width) => String(text).padEnd(width);
const width = Math.max(...rows.map((r) => r.id.length)) + 2;
console.log(
  `Graph benchmarks on ${platform}: median against the baseline, fails above +${threshold * 100} % ` +
    "and the noise floor",
);
console.log(`${pad("benchmark", width)}${pad("baseline", 12)}${pad("median", 12)}${pad("change", 10)}verdict`);
for (const r of rows) {
  const change = r.change === null ? "" : `${r.change > 0 ? "+" : ""}${r.change} %`;
  const target = r.target === null ? "" : ` (target < ${r.target} ms: ${r.targetMet ? "met" : "missed"})`;
  console.log(
    `${pad(r.id, width)}${pad(r.baseline === null ? "-" : `${r.baseline} ms`, 12)}` +
      `${pad(r.median === null ? "-" : `${r.median} ms`, 12)}${pad(change, 10)}${r.verdict}${target}`,
  );
}

const failed = rows.filter((r) => r.verdict === "SLOWER" || r.verdict === "MISSING");
const fresh = rows.filter((r) => r.verdict === "new");
if (options.report !== undefined) {
  writeFileSync(
    options.report,
    `${JSON.stringify({ platform, threshold, rows, measured, passed: failed.length === 0 }, null, 2)}\n`,
  );
}
if (fresh.length > 0) {
  console.log(`${fresh.length} benchmark(s) without a baseline: add them with --update`);
}
if (failed.length > 0) {
  console.log(`FAILED: ${failed.map((r) => `${r.id} (${r.verdict.toLowerCase()})`).join(", ")}`);
  process.exit(1);
}
console.log("passed");
