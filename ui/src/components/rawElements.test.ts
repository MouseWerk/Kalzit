import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import baseline from "./rawBaseline.json";
import {
  grownAgainst,
  RAW_KINDS,
  type RawCounts,
  rawElementUses,
  scanRawElements,
} from "./rawScan";

/**
 * The second kit guard (docs/quality/ui-kit/adoption-087.md, KIT-01). kit.test.ts keeps kit
 * classes written by hand from growing; this keeps raw controls from growing: `<button>`,
 * `<input>`, `<textarea>` and hand-made dialogs, menus and list boxes (`role="dialog"`,
 * `role="menu"`, `role="listbox"`) outside the kit. Each module's count per kind of today is the
 * baseline; it may only go down, as screens move to Button, IconButton, TextField, Checkbox,
 * Switch, SegmentedControl, Dialog, Popover, Menu and ToolbarMenu. A new module starts at zero. The
 * baseline is checked against main's, so it cannot be raised by hand either.
 */

const SRC = resolve(import.meta.dirname, "..");
const SCAN = resolve(SRC, "components/rawScan.ts");
const recorded: Record<string, RawCounts> = baseline;

/** The scan without comments and whitespace, so a reworded comment is no change of the scan. */
function scanOf(source: string): string {
  return source
    .replace(/\r\n/g, "\n")
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\s+/g, "");
}

/** The main to compare with: `origin/main`, or the commit CI pins in `KALZIT_KIT_BASE`. */
const KIT_BASE = process.env.KALZIT_KIT_BASE || "origin/main";

type MainBaseline = { counts: Record<string, RawCounts>; scan: string };
type NotCompared = { fail: boolean; reason: string };

/**
 * main's baseline and scan, or why they could not be read. Without git or the base this fails in
 * CI (`CI=true`) and is skipped on a developer's machine; main without this baseline yet (before
 * this guard merged) is always a skip.
 */
function mainBaseline(): MainBaseline | NotCompared {
  const show = (path: string) =>
    execFileSync("git", ["show", `${KIT_BASE}:ui/src/${path}`], {
      cwd: SRC,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${KIT_BASE}^{commit}`], {
      cwd: SRC,
      stdio: "ignore",
    });
  } catch {
    return {
      fail: process.env.CI === "true",
      reason: `The raw element baseline could not be compared with main's: git or ${KIT_BASE} is missing here.`,
    };
  }
  try {
    return {
      counts: JSON.parse(show("components/rawBaseline.json")) as Record<string, RawCounts>,
      scan: show("components/rawScan.ts"),
    };
  } catch {
    return { fail: false, reason: `Not checked: ${KIT_BASE} has no raw element baseline yet.` };
  }
}

describe("raw elements", () => {
  it("counts raw controls and hand-made dialogs and menus, and nothing else", () => {
    expect(rawElementUses('<button type="button" className="graph__segment">')).toEqual({
      button: 1,
    });
    expect(rawElementUses('<input type="text" />\n<input\n  type="range"\n/>')).toEqual({
      input: 2,
    });
    expect(rawElementUses("<textarea rows={3} />")).toEqual({ textarea: 1 });
    expect(rawElementUses('<div role="dialog" aria-label={label}>')).toEqual({ "role=dialog": 1 });
    expect(rawElementUses('<div role="alertdialog">')).toEqual({ "role=dialog": 1 });
    expect(rawElementUses('<ul role="menu">')).toEqual({ "role=menu": 1 });
    expect(rawElementUses('<ul role={"listbox"}>')).toEqual({ "role=listbox": 1 });
    expect(rawElementUses('const props = { role: "menu" };')).toEqual({ "role=menu": 1 });
    // Kit components, menu items, other roles and prose do not count.
    expect(rawElementUses('<Button variant="primary">Speichern</Button>')).toEqual({});
    expect(rawElementUses('<li role="menuitem">')).toEqual({});
    expect(rawElementUses('<div role="menubar">')).toEqual({});
    expect(rawElementUses('<div role="option">')).toEqual({});
    expect(rawElementUses('<div role="radiogroup">')).toEqual({});
    expect(rawElementUses("<buttonGroup />")).toEqual({});
    expect(rawElementUses('// A <button> by hand\n{/* role="menu" */}')).toEqual({});
    expect(rawElementUses("/** Not a <textarea>: the kit's TextField. */")).toEqual({});
  });

  const counts = scanRawElements(SRC);

  it("leaves the kit out", () => {
    expect(Object.keys(counts).filter((module) => module.startsWith("components/"))).toEqual([]);
  });

  it("records only known kinds", () => {
    const kinds = new Set<string>(RAW_KINDS);
    const unknown = Object.entries(recorded).flatMap(([module, byKind]) =>
      Object.keys(byKind)
        .filter((kind) => !kinds.has(kind))
        .map((kind) => `${module}: ${kind}`),
    );
    expect(unknown).toEqual([]);
  });

  it("does not grow: no module writes more raw controls than its baseline", () => {
    expect(
      grownAgainst(counts, recorded),
      "Use the kit's components (Button, IconButton, TextField, Checkbox, Switch, SegmentedControl, Dialog, Popover, Menu, ToolbarMenu) instead",
    ).toEqual([]);
  });

  it("keeps the baseline tight, so a module that moved to the kit cannot slide back", () => {
    const shrunk = Object.entries(recorded).flatMap(([module, byKind]) =>
      RAW_KINDS.filter((kind) => (counts[module]?.[kind] ?? 0) < (byKind[kind] ?? 0)).map(
        (kind) => `${module}: ${kind} ${counts[module]?.[kind] ?? 0} (baseline ${byKind[kind]})`,
      ),
    );
    expect(shrunk, "Run `npm run raw:baseline` to lower these counts").toEqual([]);
  });

  it("cannot be raised: no module grows against main's baseline", (context) => {
    const main = mainBaseline();
    if ("reason" in main) {
      if (main.fail) {
        expect.fail(main.reason);
      }
      context.skip(main.reason);
      return;
    }
    const scanChanged = scanOf(main.scan) !== scanOf(readFileSync(SCAN, "utf8"));
    expect(
      scanChanged ? [] : grownAgainst(recorded, main.counts),
      "rawBaseline.json may only go down; raising it is allowed only together with a change of the scan in rawScan.ts",
    ).toEqual([]);
  });
});
