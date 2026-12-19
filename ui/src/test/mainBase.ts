import { execFileSync } from "node:child_process";

/**
 * Reading a file as main has it, for baselines and known lists that may only shrink against
 * main (as the kit's baseline in src/components/kit.test.ts): `origin/main`, or the commit CI
 * pins in `KALZIT_KIT_BASE` (the main it fetched for the run), so a fetch during a run cannot
 * move it and both legs see the same.
 */
export const MAIN_BASE = process.env.KALZIT_KIT_BASE || "origin/main";

/** Why main's file could not be compared: a failure in CI, a skip elsewhere. */
export interface NotCompared {
  fail: boolean;
  reason: string;
}

/**
 * The file at `path` (from the repository root) on main, or why it could not be read. Without git
 * or the base this fails in CI (`CI=true`), where the checkout must fetch main, and is skipped on
 * a developer's machine; a file main does not have yet is always a skip.
 */
export function onMain(path: string): string | NotCompared {
  const cwd = import.meta.dirname;
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${MAIN_BASE}^{commit}`], {
      cwd,
      stdio: "ignore",
    });
  } catch {
    return {
      fail: process.env.CI === "true",
      reason: `${path} could not be compared with main's: git or ${MAIN_BASE} is missing here. Fetch it (\`git fetch origin +refs/heads/main:refs/remotes/origin/main\`); CI must fetch main before the UI checks.`,
    };
  }
  try {
    return execFileSync("git", ["show", `${MAIN_BASE}:${path}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return { fail: false, reason: `Not checked: ${MAIN_BASE} has no ${path} yet.` };
  }
}

/** Keys whose count is higher here than on main, as "key: here (main n)". */
export function grownAgainst(here: Record<string, number>, main: Record<string, number>): string[] {
  return Object.entries(here)
    .filter(([key, count]) => count > (main[key] ?? 0))
    .map(([key, count]) => `${key}: ${count} (main ${main[key] ?? 0})`);
}

/** The counts of a known list: its total under "total", and each rule's. */
export function listCounts(list: readonly { rule: string }[]): Record<string, number> {
  const counts: Record<string, number> = { total: list.length };
  for (const entry of list) {
    counts[entry.rule] = (counts[entry.rule] ?? 0) + 1;
  }
  return counts;
}
