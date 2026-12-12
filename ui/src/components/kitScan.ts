import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * Finds kit classes written by hand in the source (kit.test.ts). Plain Node, so the baseline can
 * be written again with `npm run kit:baseline` (scripts/kit-baseline.mjs) after a migration step.
 */

/** Kit classes that must not be written by hand any more, and their families. */
const RAW_FAMILIES =
  /^(button|button--[\w-]+|link-button|field|field__[\w-]+|input|input--[\w-]+|select|form|form__actions|hint|notice|notice--[\w-]+|menu|menu-anchor|menu__(item|separator|label|group|account)|list|list--[\w-]+|list__[\w-]+|card|card--[\w-]+|card__[\w-]+|badge|badge--[\w-]+|admin-(row|list|badge)|admin-row--[\w-]+|settings-(row|card|badge)|settings-row--[\w-]+|settings-card--[\w-]+|security-(row|card|chip)|checkbox|checkbox__[\w-]+|checkbox-field|settings-switch|segmented-control|segmented-control__option|list-toolbar|list-toolbar__[\w-]+|labelled-select|labelled-select__[\w-]+|table|table(--|__)[\w-]+|tag|tag(--|__)[\w-]+|avatar|avatar--[\w-]+|progress|progress(--|__)[\w-]+|kbd|popover|popover__[\w-]+|drawer|drawer__[\w-]+|drawer-scrim|pagination|pagination__[\w-]+|disclosure-block)$/;

/**
 * One-word values that are no class unless they stand in a className (`type="button"`,
 * `role="menu"`, `tone: "badge"`).
 */
const AMBIGUOUS = new Set([
  "button",
  "field",
  "input",
  "select",
  "form",
  "notice",
  "hint",
  "menu",
  "list",
  "card",
  "badge",
  "checkbox",
  "table",
  "tag",
  "avatar",
  "progress",
  "kbd",
  "popover",
  "drawer",
  "pagination",
]);

/** The modules of the kit itself, which write its classes by design. */
export const KIT_MODULES = new Set([
  "components/Badge.tsx",
  "components/Button.tsx",
  "components/Card.tsx",
  "components/Checkbox.tsx",
  "components/Field.tsx",
  "components/FormAlert.tsx",
  "components/Hint.tsx",
  "components/List.tsx",
  "components/Menu.tsx",
  "components/ListToolbar.tsx",
  "components/Notice.tsx",
  "components/SegmentedControl.tsx",
  "components/Switch.tsx",
  "components/Avatar.tsx",
  "components/Disclosure.tsx",
  "components/Drawer.tsx",
  "components/Kbd.tsx",
  "components/Pagination.tsx",
  "components/Popover.tsx",
  "components/Progress.tsx",
  "components/Table.tsx",
  "components/Tag.tsx",
  "components/Toggletip.tsx",
]);

/** The helpers that join class names; a literal among their arguments is a class. */
const CLASS_JOINERS = /(?:^|[^\w$.])(cx|clsx|classNames|classnames|cn)\s*$/;

/**
 * Whether the literal at `index` stands where a class goes: the value of `className` (also on the
 * next line), a `className:` property (`buttonClass({ className: "..." })`) or an argument of a
 * class joiner such as `cx()` or `clsx()`.
 */
function inClassPlace(code: string, index: number): boolean {
  const before = code.slice(Math.max(0, index - 400), index);
  if (/className(?:=\{?|\s*:)\s*$/.test(before)) {
    return true;
  }
  // The call this literal is an argument of: the nearest "(" not closed before the literal.
  let depth = 0;
  for (let at = before.length - 1; at >= 0; at -= 1) {
    const char = before[at];
    if (char === ")") {
      depth += 1;
    } else if (char === "(") {
      if (depth === 0) {
        return CLASS_JOINERS.test(before.slice(0, at));
      }
      depth -= 1;
    } else if (char === ";" || char === "{" || char === "}") {
      return false;
    }
  }
  return false;
}

/** Comment lines and JSX comments, whose quotes are prose. */
function withoutComments(source: string): string {
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Counts the string literals (double quotes or backticks) of a module that write a kit class by
 * hand. A literal counts once, however many kit classes it holds. A literal whose only kit classes
 * are ambiguous words (`"button"`, `"form"` next to a class of the screen, but also the prose of
 * `"there is no field"`) counts only where a class goes (`inClassPlace`).
 */
export function rawKitUses(source: string): number {
  const code = withoutComments(source);
  let count = 0;
  for (const match of code.matchAll(/(["`])((?:(?!\1)[^\n\\])*)\1/g)) {
    const words = (match[2] ?? "")
      .replace(/\$\{[^}]*\}/g, " ")
      .split(/\s+/)
      .filter((word) => word !== "");
    const kit = words.filter((word) => RAW_FAMILIES.test(word));
    if (kit.length === 0) {
      continue;
    }
    if (kit.every((word) => AMBIGUOUS.has(word)) && !inClassPlace(code, match.index ?? 0)) {
      continue;
    }
    count += 1;
  }
  return count + rawCheckboxes(code);
}

/**
 * Check boxes written by hand: an `<input type="checkbox">` instead of the kit's `Checkbox`. The
 * on/off switch (`role="switch"`, `settings-switch`) is a control of its own and does not count
 * here; a hand-written switch counts by its class (`settings-switch`) instead of the kit's
 * `Switch`.
 * JSX inputs close with `/>`; an arrow function's `=>` inside the tag does not end it.
 */
function rawCheckboxes(code: string): number {
  let count = 0;
  for (const match of code.matchAll(/<input\b/g)) {
    const start = match.index ?? 0;
    const end = code.indexOf("/>", start);
    const tag = code.slice(start, end === -1 ? undefined : end);
    if (
      /\btype=["{]?["']?checkbox["']/.test(tag) &&
      !/role=["{]?["']?switch["']/.test(tag) &&
      !/\bsettings-switch\b/.test(tag)
    ) {
      count += 1;
    }
  }
  return count;
}

function modules(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = resolve(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "test" ? [] : modules(path);
    }
    // Helpers in plain .ts modules can return class strings too; tests and declarations cannot.
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Per module below `src` (paths relative to it), its count of raw kit classes, where above 0. */
export function scanRawKitUses(src: string): Record<string, number> {
  const entries = modules(src)
    .map((path) => [relative(src, path).replaceAll("\\", "/"), path] as const)
    .filter(([name]) => !KIT_MODULES.has(name))
    .map(([name, path]) => [name, rawKitUses(readFileSync(path, "utf8"))] as const)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}
