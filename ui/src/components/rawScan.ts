import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * Finds controls written as raw elements outside the kit (rawElements.test.ts,
 * docs/quality/ui-kit/adoption-087.md, KIT-01). kitScan.ts counts kit classes written by hand; a
 * `<button className="graph__segment">` or a `<div role="dialog" className="x__popup">` holds no
 * kit class and slipped past it. This counts the elements and roles themselves, per module and
 * kind. Plain Node, so the baseline can be written again with `npm run raw:baseline`
 * (scripts/raw-baseline.mjs) after a migration step.
 */

/** What is counted: raw form controls, and roles that make a hand-made dialog or menu. */
export const RAW_KINDS = [
  "button",
  "input",
  "textarea",
  "role=dialog",
  "role=menu",
  "role=listbox",
] as const;

export type RawKind = (typeof RAW_KINDS)[number];

export type RawCounts = Partial<Record<RawKind, number>>;

/**
 * The kit itself, where these elements belong: every module in `components/`. A screen never
 * lives there; a new kit component that needs a raw element goes there too.
 */
export const KIT_FOLDER = "components/";

/** Comment lines and JSX comments, whose `<button>` or `role="menu"` is prose. */
function withoutComments(source: string): string {
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** A role attribute in JSX or an object: `role="menu"`, `role={"menu"}`, `role: "menu"`. */
function rolePattern(role: string): RegExp {
  return new RegExp(`\\brole(?:=\\{?|\\s*:\\s*)["'\`]${role}["'\`]`, "g");
}

const PATTERNS: Record<RawKind, RegExp> = {
  button: /<button\b/g,
  input: /<input\b/g,
  textarea: /<textarea\b/g,
  "role=dialog": rolePattern("(?:dialog|alertdialog)"),
  "role=menu": rolePattern("menu"),
  "role=listbox": rolePattern("listbox"),
};

/** The raw elements and roles of one module, by kind; kinds it does not use are left out. */
export function rawElementUses(source: string): RawCounts {
  const code = withoutComments(source);
  const counts: RawCounts = {};
  for (const kind of RAW_KINDS) {
    const found = code.match(PATTERNS[kind])?.length ?? 0;
    if (found > 0) {
      counts[kind] = found;
    }
  }
  return counts;
}

function modules(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = resolve(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "test" ? [] : modules(path);
    }
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Per module below `src` (paths relative to it) outside the kit, its raw elements by kind. */
export function scanRawElements(src: string): Record<string, RawCounts> {
  const entries = modules(src)
    .map((path) => [relative(src, path).replaceAll("\\", "/"), path] as const)
    .filter(([name]) => !name.startsWith(KIT_FOLDER))
    .map(([name, path]) => [name, rawElementUses(readFileSync(path, "utf8"))] as const)
    .filter(([, counts]) => Object.keys(counts).length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

/** Each module and kind that is above its recorded count, as "module: kind n (baseline m)". */
export function grownAgainst(
  counts: Record<string, RawCounts>,
  recorded: Record<string, RawCounts>,
): string[] {
  return Object.entries(counts).flatMap(([module, kinds]) =>
    RAW_KINDS.filter((kind) => (kinds[kind] ?? 0) > (recorded[module]?.[kind] ?? 0)).map(
      (kind) =>
        `${module}: ${kind} ${kinds[kind] ?? 0} (baseline ${recorded[module]?.[kind] ?? 0})`,
    ),
  );
}
