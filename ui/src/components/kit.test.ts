import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { listCssFiles, parseCss } from "../test/cssParse";
import baseline from "./kitBaseline.json";
import { handlesContextMenu, ownContextMenus } from "./kitContextScan";
import { KIT_MODULES, rawKitUses, scanRawKitUses } from "./kitScan";

/**
 * Guards of the UI kit (docs/quality/ui/components-2026-12-03.md). Screens are built from the
 * kit's components, so a glitch fixed once (a hover, a corner, a spacing) stays fixed on every
 * screen. Two rules keep it that way:
 *
 * 1. The kit's look lives in its own stylesheets. Another sheet may place a kit element in its
 *    context (`.toolbar .button`, `.toolbar-menu__list.menu`), but never restyle a kit class on
 *    its own (`.button--danger { ... }` in an area's sheet): such a rule ties with the kit's own,
 *    and which one wins would depend on which sheet happened to load last.
 * 2. Raw kit classes written by hand (`className="button button--primary"`) may not grow. Each
 *    file's count of today is the baseline; a file may only go down, until the migration to the
 *    components has removed them all. A new file starts at zero. The baseline itself is checked
 *    against main's, so it cannot be raised by hand either.
 */

const SRC = resolve(import.meta.dirname, "..");

/** The kit's stylesheets. */
const KIT_SHEETS = [
  "components/button.css",
  "components/field.css",
  "components/menu.css",
  "components/contextMenu.css",
  "components/list.css",
  "components/card.css",
  "components/badge.css",
  "components/notice.css",
  "components/dialog.css",
  "components/checkbox.css",
  // The kit's own Select: its closed control is a `.select` drawn as a button.
  "components/select.css",
  "components/toast.css",
  "components/switch.css",
  "components/segmented.css",
  "components/listToolbar.css",
  "components/figureTile.css",
  "components/table.css",
  "components/tag.css",
  "components/popover.css",
  "components/drawer.css",
  "components/disclosure.css",
  "components/pagination.css",
  "components/progress.css",
  "components/avatar.css",
  "components/kbd.css",
];

function classesOf(selector: string): string[] {
  return [...selector.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(([, name]) => name ?? "");
}

/** A selector part without the conditions in :not(), :is(), :where(), :has() and [attributes]. */
function withoutConditions(part: string): string {
  return part
    .replace(/:(not|is|where|has)\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .trim();
}

const splitList = (selector: string) => selector.split(/,(?![^()]*\))/).map((part) => part.trim());

/**
 * The kit's own classes: those its rules style, the first step of each selector (`.icon` in
 * `.field__error .icon` belongs to the icons, which the field only sizes).
 */
const kitClasses = new Set(
  KIT_SHEETS.flatMap((file) =>
    parseCss(readFileSync(resolve(SRC, file), "utf8")).flatMap((rule) =>
      splitList(rule.selector).flatMap((part) =>
        classesOf(withoutConditions(part).split(/[\s>+~]+/)[0] ?? ""),
      ),
    ),
  ),
);

/**
 * The selectors a part stands for once its `:is()` and `:where()` lists are written out:
 * `:where(.button--danger)` is `.button--danger`, `.toolbar :is(.a, .b)` is `.toolbar .a` and
 * `.toolbar .b`. A list of states (`:is(:disabled, [aria-disabled])`) writes out to states.
 */
function expandMatches(part: string): string[] {
  const start = part.search(/:(is|where)\(/);
  if (start < 0) {
    return [part];
  }
  const open = part.indexOf("(", start);
  let depth = 0;
  let end = open;
  for (; end < part.length; end += 1) {
    if (part[end] === "(") {
      depth += 1;
    } else if (part[end] === ")") {
      depth -= 1;
      if (depth === 0) {
        break;
      }
    }
  }
  const head = part.slice(0, start);
  const tail = part.slice(end + 1);
  return splitList(part.slice(open + 1, end)).flatMap((inner) =>
    expandMatches(`${head}${inner}${tail}`),
  );
}

/**
 * A leading ancestor that every element has: `html`, `body`, `:root` or `*`, with nothing but
 * states and attributes on it. A theme (`:root[data-theme]`) is a real context and stays.
 */
const GLOBAL_STEP =
  /^(?:html|body|\*|(?=:root))(?:\[[^\]]*\]|::?[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?)*\s*(?:[>+~]\s*|\s+)(?=\S)/;

/** The selector without its leading global ancestors (`:root .button` is `.button`). */
function withoutGlobalAncestors(selector: string): string {
  let rest = selector.trim();
  for (;;) {
    const step = GLOBAL_STEP.exec(rest);
    if (step === null || step[0].includes("[data-theme")) {
      return rest;
    }
    rest = rest.slice(step[0].length);
  }
}

/**
 * Whether one part of a selector list restyles kit classes on their own: a single compound
 * (no descendant or child step) whose classes are all the kit's, also when written inside
 * `:is()` or `:where()`. States (`:hover`, `[aria-disabled]`, `:not(...)`) do not count as
 * context, and neither does an element (`button.button--danger` is every danger button) or an
 * ancestor every element has (`body .button`); another class or a theme
 * (`:root[data-theme] .menu__item`) does.
 */
function restylesKit(part: string): boolean {
  return expandMatches(part).some((selector) => {
    const bare = withoutConditions(withoutGlobalAncestors(selector));
    if (/[\s>+~]/.test(bare)) {
      return false;
    }
    const compound = bare.replace(/::?[\w-]+/g, "").replace(/^[a-z][\w-]*/i, "");
    const names = classesOf(compound);
    return names.length > 0 && names.every((name) => kitClasses.has(name));
  });
}

describe("the kit's stylesheets", () => {
  it("finds the kit's classes", () => {
    for (const name of ["button", "button--primary", "field__hint", "menu__item", "list__row"]) {
      expect(kitClasses.has(name), name).toBe(true);
    }
  });

  it("tells a restyled kit class from one placed in context", () => {
    expect(restylesKit(".button--danger")).toBe(true);
    expect(restylesKit('.button--danger:hover:not(:disabled, [aria-disabled="true"])')).toBe(true);
    expect(restylesKit(".menu__item.toolbar-menu__item--danger")).toBe(true);
    expect(restylesKit(".toolbar .button")).toBe(false);
    expect(restylesKit(".toolbar-menu__list.menu")).toBe(false);
    expect(restylesKit(".steps__add > .button")).toBe(false);
    expect(restylesKit(":root[data-theme] .menu__item")).toBe(false);
    // Written inside :is() or :where(), or on an element, it is still the kit class on its own.
    expect(restylesKit(":where(.button--danger)")).toBe(true);
    expect(restylesKit(":is(.button--danger, .settings-x)")).toBe(true);
    expect(restylesKit(".button:is(.button--secondary, .button--ghost):disabled")).toBe(true);
    expect(restylesKit("button.button--danger")).toBe(true);
    expect(restylesKit("a.button:hover")).toBe(true);
    expect(restylesKit(".toolbar :is(.button, .input)")).toBe(false);
    expect(restylesKit(":where(.toolbar) .button")).toBe(false);
    // An ancestor every element has is no context; a theme is.
    expect(restylesKit(":root .button--danger")).toBe(true);
    expect(restylesKit("body .button")).toBe(true);
    expect(restylesKit("* .menu__item")).toBe(true);
    expect(restylesKit("html > body .button:hover")).toBe(true);
    expect(restylesKit('html[dir="rtl"] .menu__item')).toBe(true);
    expect(restylesKit(':root[data-theme="dark"] .button--danger')).toBe(false);
    expect(restylesKit("body .toolbar .button")).toBe(false);
  });

  it("keeps the kit in its own files: no other sheet restyles a kit class on its own", () => {
    const offenders = listCssFiles(SRC)
      .filter((file) => !KIT_SHEETS.includes(file))
      .flatMap((file) =>
        parseCss(readFileSync(resolve(SRC, file), "utf8")).flatMap((rule) =>
          rule.selector
            .split(/,(?![^()]*\))/)
            .map((part) => part.trim())
            .filter(restylesKit)
            .map((part) => `${file}: ${part}`),
        ),
      );
    expect(offenders).toEqual([]);
  });
});

const SCAN = resolve(SRC, "components/kitScan.ts");

function readScan(): string {
  return readFileSync(SCAN, "utf8");
}

/**
 * The scan of kitScan.ts: without its list of kit modules (the next test checks it on its own),
 * its comments and its whitespace, so a reworded comment or a reformat is no change of the scan.
 * Only comments that start a line count as comments; a `//` or `/*` inside a regex stays.
 */
function scanOf(source: string): string {
  return source
    .replace(/\r\n/g, "\n")
    .replace(/export const KIT_MODULES = new Set\(\[[\s\S]*?\]\);/, "")
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\s+/g, "");
}

interface MainBaseline {
  counts: Record<string, number>;
  scan: string;
  modules: Set<string>;
}

/** Why main's baseline could not be compared: a failure in CI, a skip elsewhere. */
interface NotCompared {
  fail: boolean;
  reason: string;
}

/**
 * The main to compare with: `origin/main`, or the commit CI pins in `KALZIT_KIT_BASE` (the main
 * it fetched for the run), so a fetch during a run cannot move it and both legs see the same.
 */
const KIT_BASE = process.env.KALZIT_KIT_BASE || "origin/main";

/**
 * main's baseline, scan and kit modules (`git show <base>:...`), or why they could not be read.
 * Without git or the base this fails in CI (`CI=true`), where the checkout must fetch main, and
 * is skipped on a developer's machine; main without a baseline yet is always a skip.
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
      reason: `The kit baseline could not be compared with main's: git or ${KIT_BASE} is missing here. Fetch it (\`git fetch origin +refs/heads/main:refs/remotes/origin/main\`); CI must fetch main before the UI checks.`,
    };
  }
  try {
    const scan = show("components/kitScan.ts");
    const block = /export const KIT_MODULES = new Set\(\[([\s\S]*?)\]\);/.exec(scan)?.[1] ?? "";
    return {
      counts: JSON.parse(show("components/kitBaseline.json")) as Record<string, number>,
      scan,
      modules: new Set([...block.matchAll(/"([^"]+)"/g)].map(([, name]) => name ?? "")),
    };
  } catch {
    return { fail: false, reason: `Not checked: ${KIT_BASE} has no kit baseline yet.` };
  }
}

describe("raw kit classes", () => {
  it("counts what a hand-written class looks like, and nothing else", () => {
    expect(rawKitUses('<button type="button" className="button button--primary">')).toBe(1);
    expect(rawKitUses('<div className="field"><span className="field__hint">')).toBe(2);
    expect(rawKitUses('const look = "button button--ghost icon-button";')).toBe(1);
    // One template literal with a literal inside it counts once.
    expect(rawKitUses("className={`button $" + '{primary ? "button--primary" : ""}`}')).toBe(1);
    expect(rawKitUses('<li className="admin-row" role="button" data-kind="field">')).toBe(1);
    expect(rawKitUses('<input type="button" name="input" />')).toBe(0);
    expect(rawKitUses('<div className="settings-row__text">')).toBe(0);
    expect(rawKitUses('// The "button button--primary" of the form\n{/* a "field" */}')).toBe(0);
    expect(rawKitUses('<div className="form admin-account__form">')).toBe(1);
    expect(rawKitUses('<li className="list__row">')).toBe(1);
    expect(rawKitUses('const look = "card card--padded";')).toBe(1);
    expect(rawKitUses('<div role="menu" data-shape="list">')).toBe(0);
    expect(rawKitUses('throw detail("steps.field_missing", "there is no field " + name);')).toBe(0);
    // An ambiguous word counts where a class goes: on the next line, in a class joiner.
    expect(rawKitUses('<span\n  className={\n    "badge"\n  }\n>')).toBe(1);
    expect(rawKitUses('<div className={cx("card", open && "is-open")}>')).toBe(1);
    expect(rawKitUses('const look = clsx(\n  wide ? "wide" : null,\n  "button",\n);')).toBe(1);
    expect(rawKitUses('buttonClass({ variant: "ghost", className: "button" })')).toBe(1);
    expect(rawKitUses('format(t("x"), "button")')).toBe(0);
    // A check box by hand counts; a switch by hand counts once, by its class, not as a check box
    // too; the kit's Checkbox and Switch are fine.
    expect(
      rawKitUses('<input\n  type="checkbox"\n  onChange={(e) => set(e.currentTarget.checked)}\n/>'),
    ).toBe(1);
    expect(rawKitUses('<input type="checkbox" role="switch" className="settings-switch" />')).toBe(
      1,
    );
    expect(rawKitUses("<Switch checked={on} aria-labelledby={id} onChange={toggle} />")).toBe(0);
    // A segmented control and a list toolbar by hand count too.
    expect(rawKitUses('<div className="segmented-control" role="radiogroup">')).toBe(1);
    expect(rawKitUses('<button type="button" className="segmented-control__option">')).toBe(1);
    expect(rawKitUses('<div className="list-toolbar">')).toBe(1);
    expect(rawKitUses('<div className="labelled-select">')).toBe(1);
    expect(rawKitUses('<Checkbox label="Archiv" checked={on} onChange={toggle} />')).toBe(0);
    expect(rawKitUses('<label className="checkbox"><input type="checkbox" />x</label>')).toBe(2);
    expect(rawKitUses('<div role="menuitemcheckbox" aria-checked="true">')).toBe(0);
  });

  const counts = scanRawKitUses(SRC);
  const recorded: Record<string, number> = baseline;

  it("does not grow: no module writes more kit classes by hand than its baseline", () => {
    const grown = Object.entries(counts)
      .filter(([file, count]) => count > (recorded[file] ?? 0))
      .map(([file, count]) => `${file}: ${count} (baseline ${recorded[file] ?? 0})`);
    expect(
      grown,
      "Use the kit's components (Button, Field, Menu, List, Card, Badge, Notice) instead",
    ).toEqual([]);
  });

  it("keeps the baseline tight, so a module that moved to the kit cannot slide back", () => {
    const shrunk = Object.entries(recorded)
      .filter(([file, count]) => (counts[file] ?? 0) < count)
      .map(([file, count]) => `${file}: ${counts[file] ?? 0} (baseline ${count})`);
    expect(shrunk, "Run `npm run kit:baseline` to lower these counts").toEqual([]);
  });

  it("cannot be raised: no module and no kit module grows against main's baseline", (context) => {
    const main = mainBaseline();
    if ("reason" in main) {
      if (main.fail) {
        expect.fail(main.reason);
      }
      context.skip(main.reason);
      return;
    }
    const scanChanged = scanOf(main.scan) !== scanOf(readScan());
    const grown = scanChanged
      ? []
      : Object.entries(recorded)
          .filter(([file, count]) => count > (main.counts[file] ?? 0))
          .map(([file, count]) => `${file}: ${count} (main ${main.counts[file] ?? 0})`);
    expect(
      grown,
      "kitBaseline.json may only go down; raising it is allowed only together with a change of the scan in kitScan.ts",
    ).toEqual([]);
    const exempted = [...KIT_MODULES]
      .filter((module) => !main.modules.has(module))
      .filter((module) => !module.startsWith("components/") || (main.counts[module] ?? 0) > 0);
    expect(
      exempted,
      "KIT_MODULES may only gain the kit's own new components, never a screen that writes kit classes",
    ).toEqual([]);
  });

  it("tells a change of the scan from a reworded comment or a reformat", () => {
    const scan = readScan();
    expect(scanOf(scan)).toBe(scanOf(scan.replace(/\n/g, "\r\n").replace(/ {2}/g, "    ")));
    expect(scanOf(scan)).toBe(
      scanOf(scan.replace("/** The modules of the kit itself", "/** Other words")),
    );
    expect(scanOf(scan)).toBe(scanOf(`// A new note\n${scan}`));
    expect(scanOf(scan)).toBe(
      scanOf(
        scan.replace('"components/Badge.tsx",', '"components/Badge.tsx",\n  "components/New.tsx",'),
      ),
    );
    expect(scanOf(scan)).not.toBe(scanOf(scan.replace('"form",', '"form",\n  "table",')));
  });

  it("leaves the kit's own modules out", () => {
    for (const module of KIT_MODULES) {
      expect(counts[module], module).toBeUndefined();
    }
  });
});

describe("context menus", () => {
  it("tells a right click handled by hand from prose", () => {
    expect(handlesContextMenu("<div onContextMenu={(event) => event.preventDefault()} />")).toBe(
      true,
    );
    expect(handlesContextMenu('host.addEventListener("contextmenu", open);')).toBe(true);
    expect(handlesContextMenu("// A right click (contextmenu) opens the browser's menu")).toBe(
      false,
    );
    expect(handlesContextMenu("{...menu.trigger}")).toBe(false);
  });

  it("leaves every right click to the kit's ContextMenu: no module opens a menu of its own", () => {
    expect(ownContextMenus(SRC)).toEqual([]);
  });
});
