import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  listCssFiles,
  parseCss,
  type StyleRule,
  stripComments as stripCssComments,
} from "./cssParse.ts";

/**
 * The cascade check (board KitCss087, frames 10 and 11): with cascade layers the load order of
 * the style sheets decides nothing between layers. Within one layer it still does, when two rules
 * of different sheets tie: same specificity, same state, possibly the same element, the same
 * property with another value. This module finds those ties, and the rules of areas that restyle
 * an element of the kit. Plain Node, so `npm run cascade:baseline` can write the baseline.
 *
 * Limits, as in the board: classes come from literal `className` texts (also through a local
 * variable and `buttonClass()`) and from the kit's components (KIT_ROOTS); names put together
 * from variables are not seen, and ancestors of a selector are not compared. The result is an
 * upper estimate; the visual comparison decides what is visible.
 */

/** The layer order of public/layers.css, the kit's sublayers in place of `kit`. */
export const LAYER_ORDER = [
  "reset",
  "tokens",
  "base",
  "vendor",
  "kit",
  "shell",
  "features",
  "utilities",
  "overrides",
] as const;

export const KIT_SUBLAYERS = ["kit.parts", "kit.composed"] as const;

/** Every layer a rule may name. */
export const KNOWN_LAYERS: ReadonlySet<string> = new Set<string>([
  ...LAYER_ORDER.filter((layer) => layer !== "kit"),
  ...KIT_SUBLAYERS,
]);

/** At-rules that may stand outside a layer: they style nothing on their own. */
const UNLAYERED_AT_RULES = /^@(font-face|property)\b/;

/**
 * Sheets with rules in more than one layer: styles/components.css starts with the kit's icons
 * (Icon.tsx), the rest is the shell's.
 */
const MIXED_SHEETS: Readonly<Record<string, readonly string[]>> = {
  "styles/components.css": ["kit.parts", "shell"],
};

/** The layers a sheet's rules may stand in, from where the sheet lies. */
export function layersOfSheet(file: string): readonly string[] {
  return MIXED_SHEETS[file] ?? [layerOfSheet(file)];
}

/** The layer a sheet's rules belong to, from where the sheet lies (the last of a mixed sheet). */
export function layerOfSheet(file: string): string {
  const mixed = MIXED_SHEETS[file];
  if (mixed !== undefined) {
    return mixed.at(-1) ?? "shell";
  }
  if (file.startsWith("styles/")) {
    return file.replace(/^styles\//, "").replace(/\.css$/, "");
  }
  if (file.startsWith("components/")) {
    return KIT_COMPOSED_SHEETS.has(file) ? "kit.composed" : "kit.parts";
  }
  if (file.startsWith("shell/")) {
    return "shell";
  }
  if (file === "appearance/appearance.css") {
    return "overrides";
  }
  return "features";
}

/** The kit's building blocks made of other building blocks; the rest of components/ are parts. */
export const KIT_COMPOSED_SHEETS: ReadonlySet<string> = new Set([
  "components/contextMenu.css",
  "components/dialog.css",
  "components/drawer.css",
  "components/emptyState.css",
  "components/iconButton.css",
  "components/listToolbar.css",
  "components/pagination.css",
  "components/queryPreview.css",
  "components/toast.css",
]);

/** Sheets that only bring third-party CSS into the layer vendor (`@import ... layer(vendor)`). */
export const VENDOR_SHEETS: ReadonlySet<string> = new Set(["panels/timeseries/uplot.css"]);

/**
 * The classes on the root element of each kit component that takes a `className`, which lands
 * on that same element. A name stands for itself and its modifiers (`button` for
 * `button--ghost` too). cascade.test.ts checks that every such component is listed.
 */
export const KIT_ROOTS: Readonly<Record<string, readonly string[]>> = {
  Avatar: ["avatar"],
  Badge: ["badge"],
  Button: ["button", "link-button"],
  LinkButton: ["button", "link-button"],
  Card: ["card"],
  Checkbox: ["checkbox", "checkbox__box", "checkbox-field"],
  CutText: [],
  Dialog: ["dialog"],
  FormDialog: ["dialog"],
  FieldGroup: ["field"],
  TabLinks: ["tabs"],
  Disclosure: ["disclosure-block"],
  Drawer: ["drawer"],
  Field: ["field"],
  FigureTiles: ["figure-tiles"],
  FloatingTooltip: ["floating-tooltip"],
  FormAlert: ["form-alert"],
  Hint: ["hint"],
  Icon: ["icon"],
  IconButton: ["button", "icon-button"],
  Input: ["input"],
  LabelledSelect: ["labelled-select"],
  List: ["list"],
  ListToolbar: ["list-toolbar"],
  Menu: ["menu"],
  NativeSelect: ["select"],
  Notice: ["notice"],
  Pagination: ["pagination"],
  Progress: ["progress"],
  Row: ["list__row"],
  SegmentedControl: ["segmented-control"],
  Select: ["select"],
  Skeleton: ["skeleton", "skeleton-group"],
  Switch: ["settings-switch"],
  Table: ["table"],
  Tag: ["tag"],
  Textarea: ["input"],
  ToolbarMenu: ["button", "icon-button", "toolbar-menu__button"],
};

/** The kit's components (components/*.tsx) that take a `className`, from their parameters. */
export function kitComponentsWithClassName(root: string): string[] {
  const dir = join(root, "components");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
    .flatMap((name) =>
      [
        ...readFileSync(join(dir, name), "utf8").matchAll(
          /export function ([A-Z]\w*)\(\s*\{([^}]*)\}/g,
        ),
      ]
        .filter(([, , params]) => /\bclassName\b/.test(params ?? ""))
        .map(([, component]) => component ?? ""),
    )
    .sort();
}

export interface Located {
  file: string;
  line: number;
  /** The @media and @supports around the rule, outermost first, "" for none. */
  conditions: string;
  selector: string;
  property: string;
  value: string;
}

export interface Tie {
  layer: string;
  a: Located;
  b: Located;
}

/** Where a rule applies: its conditions, if any, then its selector. */
const scoped = ({ conditions, selector }: Located) =>
  conditions === "" ? selector : `${conditions} ${selector}`;

/** A tie without line numbers, stable while the sheets around it change. */
export function tieKey({ layer, a, b }: Tie): string {
  return `${layer} | ${a.file} ${scoped(a)} { ${a.property} } | ${b.file} ${scoped(b)} { ${b.property} }`;
}

export function restyleKey(found: Located): string {
  return `${found.file} ${scoped(found)} { ${found.property} }`;
}

// ---------------------------------------------------------------------------------------------
// Selectors

/** Splits at top-level commas (not inside parentheses or brackets). */
export function splitList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of selector) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
}

/** The compounds of a complex selector, outermost first (combinators dropped). */
export function compounds(selector: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of selector.trim()) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (depth === 0 && /[\s>+~]/.test(char)) {
      if (current !== "") found.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current !== "") found.push(current);
  return found;
}

type Specificity = [number, number, number];

const add = (x: Specificity, y: Specificity): Specificity => [
  x[0] + y[0],
  x[1] + y[1],
  x[2] + y[2],
];
const greater = (x: Specificity, y: Specificity) =>
  x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2];

/** The specificity of one complex selector (no list), as the browser counts it. */
export function specificity(selector: string): Specificity {
  let total: Specificity = [0, 0, 0];
  let index = 0;
  const s = selector;
  while (index < s.length) {
    const char = s[index] ?? "";
    if (char === "#") {
      total = add(total, [1, 0, 0]);
      index = skipName(s, index + 1);
    } else if (char === ".") {
      total = add(total, [0, 1, 0]);
      index = skipName(s, index + 1);
    } else if (char === "[") {
      total = add(total, [0, 1, 0]);
      index = s.indexOf("]", index) + 1;
    } else if (char === ":") {
      const element = s[index + 1] === ":";
      const start = index + (element ? 2 : 1);
      const end = skipName(s, start);
      const name = s.slice(start, end).toLowerCase();
      let next = end;
      let argument = "";
      if (s[end] === "(") {
        const close = closing(s, end);
        argument = s.slice(end + 1, close);
        next = close + 1;
      }
      if (element || ["before", "after", "first-line", "first-letter"].includes(name)) {
        total = add(total, [0, 0, 1]);
      } else if (name === "where") {
        // Nothing.
      } else if (name === "is" || name === "not" || name === "has" || name === "matches") {
        total = add(total, maxSpecificity(argument));
      } else if (name === "nth-child" || name === "nth-last-child") {
        total = add(total, [0, 1, 0]);
        const of = /\bof\s+(.*)$/.exec(argument);
        if (of?.[1] !== undefined) total = add(total, maxSpecificity(of[1]));
      } else {
        total = add(total, [0, 1, 0]);
      }
      index = next;
    } else if (/[a-zA-Z]/.test(char)) {
      total = add(total, [0, 0, 1]);
      index = skipName(s, index);
    } else {
      index += 1;
    }
  }
  return total;
}

function maxSpecificity(list: string): Specificity {
  let best: Specificity = [0, 0, 0];
  for (const part of splitList(list)) {
    const value = specificity(part);
    if (greater(value, best)) best = value;
  }
  return best;
}

function skipName(s: string, from: number): number {
  let index = from;
  while (index < s.length && /[\w-]/.test(s[index] ?? "")) index += 1;
  return index;
}

function closing(s: string, open: number): number {
  let depth = 0;
  for (let index = open; index < s.length; index += 1) {
    if (s[index] === "(") depth += 1;
    if (s[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return s.length;
}

export interface Subject {
  tag: string | null;
  classes: string[];
  /** Pseudo-classes, attributes and the pseudo-element of the subject, sorted. */
  state: string;
  /** The same, one entry each. */
  states: string[];
}

/** The subject: the last compound, its classes, its element and its state. */
export function subjectOf(selector: string): Subject {
  const last = compounds(selector).at(-1) ?? "";
  const classes: string[] = [];
  const state: string[] = [];
  let tag: string | null = null;
  let index = 0;
  while (index < last.length) {
    const char = last[index] ?? "";
    if (char === ".") {
      const end = skipName(last, index + 1);
      classes.push(last.slice(index + 1, end));
      index = end;
    } else if (char === "[") {
      const end = last.indexOf("]", index) + 1;
      state.push(last.slice(index, end));
      index = end;
    } else if (char === ":") {
      const start = index;
      const end = skipName(last, index + (last[index + 1] === ":" ? 2 : 1));
      const close = last[end] === "(" ? closing(last, end) + 1 : end;
      state.push(last.slice(start, close));
      index = close;
    } else if (char === "#") {
      const end = skipName(last, index + 1);
      state.push(last.slice(index, end));
      index = end;
    } else if (/[a-zA-Z*]/.test(char)) {
      const end = char === "*" ? index + 1 : skipName(last, index);
      if (char !== "*") tag = last.slice(index, end).toLowerCase();
      index = end;
    } else {
      index += 1;
    }
  }
  const states = [...new Set(state)].sort();
  return { tag, classes: [...new Set(classes)].sort(), state: states.join(""), states };
}

// ---------------------------------------------------------------------------------------------
// Properties

const SIDES = ["top", "right", "bottom", "left"] as const;
const LOGICAL: Record<string, readonly string[]> = {
  "block-start": ["top"],
  "block-end": ["bottom"],
  "inline-start": ["left"],
  "inline-end": ["right"],
  block: ["top", "bottom"],
  inline: ["left", "right"],
};
const sideOf = (word: string): readonly string[] | null =>
  (SIDES as readonly string[]).includes(word) ? [word] : (LOGICAL[word] ?? null);
const CORNERS: Record<string, readonly string[]> = {
  "top-left": ["top-left"],
  "top-right": ["top-right"],
  "bottom-left": ["bottom-left"],
  "bottom-right": ["bottom-right"],
  "start-start": ["top-left"],
  "start-end": ["top-right"],
  "end-start": ["bottom-left"],
  "end-end": ["bottom-right"],
};

const SHORTHANDS: Record<string, readonly string[]> = {
  outline: ["outline-color", "outline-style", "outline-width"],
  background: [
    "background-color",
    "background-image",
    "background-position-x",
    "background-position-y",
    "background-size",
    "background-repeat",
    "background-attachment",
    "background-origin",
    "background-clip",
  ],
  "background-position": ["background-position-x", "background-position-y"],
  font: [
    "font-style",
    "font-variant",
    "font-weight",
    "font-stretch",
    "font-size",
    "font-family",
    "line-height",
  ],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  "flex-flow": ["flex-direction", "flex-wrap"],
  gap: ["row-gap", "column-gap"],
  "grid-gap": ["row-gap", "column-gap"],
  "grid-template": ["grid-template-rows", "grid-template-columns", "grid-template-areas"],
  grid: [
    "grid-template-rows",
    "grid-template-columns",
    "grid-template-areas",
    "grid-auto-rows",
    "grid-auto-columns",
    "grid-auto-flow",
  ],
  "grid-area": ["grid-row-start", "grid-row-end", "grid-column-start", "grid-column-end"],
  "grid-row": ["grid-row-start", "grid-row-end"],
  "grid-column": ["grid-column-start", "grid-column-end"],
  overflow: ["overflow-x", "overflow-y"],
  "overflow-inline": ["overflow-x"],
  "overflow-block": ["overflow-y"],
  "place-items": ["align-items", "justify-items"],
  "place-content": ["align-content", "justify-content"],
  "place-self": ["align-self", "justify-self"],
  transition: [
    "transition-property",
    "transition-duration",
    "transition-timing-function",
    "transition-delay",
    "transition-behavior",
  ],
  animation: [
    "animation-name",
    "animation-duration",
    "animation-timing-function",
    "animation-delay",
    "animation-iteration-count",
    "animation-direction",
    "animation-fill-mode",
    "animation-play-state",
  ],
  "text-decoration": [
    "text-decoration-line",
    "text-decoration-color",
    "text-decoration-style",
    "text-decoration-thickness",
  ],
  "list-style": ["list-style-type", "list-style-position", "list-style-image"],
  columns: ["column-width", "column-count"],
  container: ["container-name", "container-type"],
  "inline-size": ["width"],
  "block-size": ["height"],
  "min-inline-size": ["min-width"],
  "max-inline-size": ["max-width"],
  "min-block-size": ["min-height"],
  "max-block-size": ["max-height"],
};

/** The longhands a property sets, logical sides mapped to physical ones (left to right). */
export function longhands(property: string): string[] {
  const p = property.toLowerCase();
  if (p.startsWith("--")) return [p];
  const shorthand = SHORTHANDS[p];
  if (shorthand !== undefined) return [...shorthand];
  // margin, padding, scroll-margin, scroll-padding and inset with their sides.
  for (const box of ["margin", "padding", "scroll-margin", "scroll-padding"]) {
    if (p === box) return SIDES.map((side) => `${box}-${side}`);
    if (p.startsWith(`${box}-`)) {
      const sides = sideOf(p.slice(box.length + 1));
      if (sides !== null) return sides.map((side) => `${box}-${side}`);
    }
  }
  if (p === "inset") return [...SIDES];
  if (p.startsWith("inset-")) {
    const sides = sideOf(p.slice(6));
    if (sides !== null) return [...sides];
  }
  if (p === "border-radius") return Object.values(CORNERS).map(([c]) => `border-${c}-radius`);
  const corner = /^border-([a-z]+-[a-z]+)-radius$/.exec(p);
  if (corner?.[1] !== undefined && CORNERS[corner[1]] !== undefined) {
    return (CORNERS[corner[1]] ?? []).map((c) => `border-${c}-radius`);
  }
  if (p.startsWith("border")) {
    const rest = p === "border" ? [] : p.slice(7).split("-");
    const aspects = ["width", "style", "color"];
    let sides: readonly string[] = SIDES;
    let aspect: readonly string[] = aspects;
    const last = rest.at(-1);
    if (last !== undefined && aspects.includes(last)) {
      aspect = [last];
      rest.pop();
    }
    if (rest.length > 0) {
      const side = sideOf(rest.join("-"));
      if (side === null) return [p];
      sides = side;
    }
    return sides.flatMap((side) => aspect.map((a) => `border-${side}-${a}`));
  }
  return [p];
}

/** Whether two declarations of overlapping properties can set different values. */
function differ(a: Located, b: Located): boolean {
  if (a.value === b.value) return false;
  if (a.property !== b.property) {
    // A longhand whose value stands in the shorthand's value sets the same.
    const [short, long] = longhands(a.property).length > 1 ? [a, b] : [b, a];
    if (short.value.split(" ").includes(long.value)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Classes on one element

/** Class names in the string literals of a piece of source. */
function literalClasses(expression: string): string[] {
  const names: string[] = [];
  for (const [, , text] of expression.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/gs)) {
    for (const word of (text ?? "").replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) {
      if (/^[a-z][a-z0-9]*(?:[-_]{1,2}[a-z0-9]+)*$/.test(word)) names.push(word);
    }
  }
  return names;
}

/** The expression after `at`: a string literal, or a balanced {...}, (...) or up to , ) or }. */
function expressionAt(source: string, at: number): string {
  let index = at;
  while (/\s/.test(source[index] ?? "")) index += 1;
  const first = source[index];
  if (first === '"' || first === "'" || first === "`") {
    const end = source.indexOf(first, index + 1);
    return source.slice(index, end + 1);
  }
  let depth = 0;
  let end = index;
  for (; end < source.length; end += 1) {
    const char = source[end];
    if (char === "{" || char === "(" || char === "[") depth += 1;
    else if (char === "}" || char === ")" || char === "]") {
      if (depth === 0) break;
      depth -= 1;
      if (depth === 0 && first === "{") {
        end += 1;
        break;
      }
    } else if ((char === "," || char === ";" || char === "\n") && depth === 0) break;
  }
  return source.slice(index, end);
}

/** `buttonClass({ variant: "ghost", className: "x" })` stands for `button button--ghost x`. */
function buttonClasses(expression: string): string[] {
  const names: string[] = [];
  for (const [, args] of expression.matchAll(/buttonClass\(([^)]*)\)/g)) {
    const variant = /variant:\s*"([\w-]+)"/.exec(args ?? "")?.[1] ?? "secondary";
    names.push(variant === "link" ? "link-button" : "button", `button--${variant}`);
    if (/size:\s*"small"/.test(args ?? "")) names.push("button--small");
    if (/block:\s*true/.test(args ?? "")) names.push("button--block");
  }
  return names;
}

/** The kit's buttons and the variant each draws without a `variant` prop. */
const BUTTON_DEFAULTS: Readonly<Record<string, string>> = {
  Button: "secondary",
  LinkButton: "secondary",
  IconButton: "ghost",
  ToolbarMenu: "ghost",
};

/** The text of the JSX opening tag that starts at `start` (`<Name ... >`). */
function openingTag(source: string, start: number): string {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (char === ">" && depth === 0) return source.slice(start, index + 1);
  }
  return source.slice(start);
}

/** The nearest JSX opening tag around `at`: its name and its text. */
function enclosingTag(source: string, at: number): { name: string; tag: string } | null {
  const from = Math.max(0, at - 3000);
  const starts = [...source.slice(from, at).matchAll(/<([A-Za-z][\w.]*)/g)];
  for (const start of starts.reverse()) {
    const index = from + (start.index ?? 0);
    const tag = openingTag(source, index);
    if (index + tag.length > at) {
      return { name: start[1] ?? "", tag };
    }
  }
  return null;
}

/**
 * Where a component's className lands, with the modifiers of its root classes; for the kit's
 * buttons only the variant, size and block the tag asks for.
 */
function rootClasses(component: string, tag: string, known: ReadonlySet<string>): string[] {
  const fallback = BUTTON_DEFAULTS[component];
  if (fallback !== undefined) {
    const buttonLook =
      component === "ToolbarMenu" && /\bappearance="button"/.test(tag)
        ? "secondary"
        : (/\bvariant="([\w-]+)"/.exec(tag)?.[1] ?? (/\bvariant=\{/.test(tag) ? "*" : fallback));
    const variants =
      buttonLook === "*"
        ? [...known].filter((name) => name.startsWith("button--"))
        : buttonLook === "ghost-danger"
          ? ["button--ghost", "button--ghost-danger"]
          : [`button--${buttonLook}`];
    const rest = (KIT_ROOTS[component] ?? []).filter((base) => base !== "button");
    return [
      buttonLook === "link" ? "link-button" : "button",
      ...variants,
      ...(/\bsize=/.test(tag) ? ["button--small"] : []),
      ...(/\bblock\b/.test(tag) ? ["button--block"] : []),
      ...rest.filter((base) => base !== "link-button"),
    ];
  }
  return (KIT_ROOTS[component] ?? []).flatMap((base) => [
    base,
    ...[...known].filter((name) => name.startsWith(`${base}--`)),
  ]);
}

function sourceFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(path);
    }
  };
  walk(root);
  return found.sort();
}

/**
 * Sets of classes that can stand on one element: each `className` (and `className:` in props
 * objects) with its literal classes, a local variable it names, `buttonClass()` calls and the
 * root classes of the kit component it is given to.
 */
export function classGroups(root: string, cssClasses: ReadonlySet<string>): string[][] {
  const groups: string[][] = [];
  for (const path of sourceFiles(root)) {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(/\bclassName\s*[=:]\s*/g)) {
      const at = (match.index ?? 0) + match[0].length;
      const expression = expressionAt(source, at);
      const names = [...literalClasses(expression), ...buttonClasses(expression)];
      // A local variable: its initializer.
      const code = expression.replace(/(["'`])(?:\\.|(?!\1).)*\1/gs, '""');
      for (const [, name] of code.matchAll(/\b([a-z]\w*)\b/gi)) {
        const init = new RegExp(`\\b(?:const|let)\\s+${name}\\s*=\\s*`).exec(source);
        if (init !== null && name !== "className") {
          const value = expressionAt(source, init.index + init[0].length);
          names.push(...literalClasses(value), ...buttonClasses(value));
        }
      }
      // The kit component the className is given to.
      const component = enclosingTag(source, match.index ?? 0);
      if (component !== null && KIT_ROOTS[component.name] !== undefined) {
        names.push(...rootClasses(component.name, component.tag, cssClasses));
      }
      const group = [...new Set(names)].filter((name) => cssClasses.has(name));
      if (group.length > 1) groups.push(group.sort());
    }
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// Rules

export interface SheetRule {
  file: string;
  layer: string | null;
  conditions: string;
  rule: StyleRule;
}

export function readSheets(root: string): { file: string; source: string; rules: StyleRule[] }[] {
  return listCssFiles(root).map((file) => {
    const source = readFileSync(join(root, file), "utf8");
    return { file, source, rules: parseCss(source) };
  });
}

/** The rule's layer (the first @layer of its context), or null outside any. */
export function layerOf(rule: StyleRule): string | null {
  const first = rule.context[0];
  return first?.startsWith("@layer ") ? first.slice(7).trim() : null;
}

/** Rules outside a layer, in a layer not in the order, or with !important. */
export function layerProblems(root: string): string[] {
  const problems: string[] = [];
  for (const { file, source, rules } of readSheets(root)) {
    if (file === "styles/index.css") continue;
    // An @import brings third-party CSS, and only into its own layer.
    for (const [statement] of stripCssComments(source).matchAll(/@import[^;]*;/g)) {
      if (!VENDOR_SHEETS.has(file) || !/\blayer\(vendor\)\s*;$/.test(statement)) {
        problems.push(`${file}: ${statement} outside the layer vendor`);
      }
    }
    for (const rule of rules) {
      const layer = layerOf(rule);
      if (layer === null) {
        if (!UNLAYERED_AT_RULES.test(rule.selector)) {
          problems.push(`${file}:${rule.line} ${rule.selector}: outside a cascade layer`);
        }
        continue;
      }
      if (!KNOWN_LAYERS.has(layer)) {
        problems.push(`${file}:${rule.line} ${rule.selector}: unknown layer ${layer}`);
      }
      if (rule.context.slice(1).some((at) => at.startsWith("@layer"))) {
        problems.push(`${file}:${rule.line} ${rule.selector}: a layer inside a layer`);
      }
      for (const { property, value } of rule.declarations) {
        if (/!\s*important/i.test(value)) {
          problems.push(`${file}:${rule.line} ${rule.selector}: ${property} is !important`);
        }
      }
    }
  }
  return problems;
}

export interface Entry {
  file: string;
  layer: string;
  conditions: string;
  conditionList: string[];
  selector: string;
  line: number;
  specificity: string;
  subject: Subject;
  property: string;
  atoms: string[];
  value: string;
}

export function entries(root: string): Entry[] {
  const found: Entry[] = [];
  for (const { file, rules } of readSheets(root)) {
    for (const rule of rules) {
      const layer = layerOf(rule);
      if (layer === null || rule.context.some((at) => at.startsWith("@keyframes"))) continue;
      const conditionList = rule.context.slice(1);
      const conditions = conditionList.join(" ");
      for (const selector of splitList(rule.selector)) {
        const subject = subjectOf(selector);
        if (subject.classes.length === 0) continue;
        const spec = specificity(selector).join(",");
        for (const { property, value } of rule.declarations) {
          found.push({
            file,
            layer,
            conditions,
            conditionList,
            selector,
            line: rule.line,
            specificity: spec,
            subject,
            property,
            atoms: longhands(property),
            value,
          });
        }
      }
    }
  }
  return found;
}

const located = (entry: Entry): Located => ({
  file: entry.file,
  line: entry.line,
  conditions: entry.conditions,
  selector: entry.selector,
  property: entry.property,
  value: entry.value,
});

/** Every class a sheet styles. */
export function cssClassNames(root: string): Set<string> {
  const names = new Set<string>();
  for (const { rules } of readSheets(root)) {
    for (const rule of rules) {
      for (const [, name] of rule.selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) {
        if (name !== undefined) names.add(name);
      }
    }
  }
  return names;
}

/** Whether one element can carry the classes of both subjects. */
export function together(
  a: Subject,
  b: Subject,
  groupsOf: ReadonlyMap<string, ReadonlySet<number>>,
  groups: readonly (readonly string[])[],
): boolean {
  if (a.tag !== null && b.tag !== null && a.tag !== b.tag) return false;
  const union = [...new Set([...a.classes, ...b.classes])];
  if (union.length === a.classes.length || union.length === b.classes.length) return true;
  const first = union[0] ?? "";
  for (const id of groupsOf.get(first) ?? []) {
    const group = groups[id] ?? [];
    if (union.every((name) => group.includes(name))) return true;
  }
  return false;
}

export function indexGroups(groups: readonly (readonly string[])[]): Map<string, Set<number>> {
  const index = new Map<string, Set<number>>();
  groups.forEach((group, id) => {
    for (const name of group) {
      const ids = index.get(name) ?? new Set<number>();
      ids.add(id);
      index.set(name, ids);
    }
  });
  return index;
}

/** Whether every item of the shorter list is in the longer one. */
const nested = (x: readonly string[], y: readonly string[]) => {
  const [small, large] = x.length <= y.length ? [x, y] : [y, x];
  return small.every((item) => large.includes(item));
};

const pseudoElements = (states: readonly string[]) =>
  states.filter((state) => state.startsWith("::")).join("");

/** States that can hold at once on one box: the same pseudo-element, one set within the other. */
const sameParts = (x: readonly string[], y: readonly string[]) =>
  pseudoElements(x) === pseudoElements(y) && nested(x, y);

/**
 * Ties between rules of two sheets in the same layer: conditions (@media, @supports) of which
 * one holds the other's, the same specificity, states of the subject of which one holds the
 * other's (a hover rule meets a rule without a state on a hovered element), a possible common
 * element and an overlapping property with another value. Which one wins depends on the order
 * the sheets load in. Subjects without a class (`.area td`, `[data-menu-open]`) are left out:
 * taken in, they met about 11,000 rules, nearly all on other elements.
 */
export function findTies(root: string): Tie[] {
  const all = entries(root);
  const cssClasses = cssClassNames(root);
  const groups = classGroups(root, cssClasses);
  const groupsOf = indexGroups(groups);
  // Candidates meet through a shared subject class or a group that holds a class of each.
  const byClass = new Map<string, Entry[]>();
  for (const entry of all) {
    for (const name of entry.subject.classes) {
      const list = byClass.get(name) ?? [];
      list.push(entry);
      byClass.set(name, list);
    }
  }
  const neighbours = (name: string): Set<string> => {
    const found = new Set([name]);
    for (const id of groupsOf.get(name) ?? [])
      for (const other of groups[id] ?? []) found.add(other);
    return found;
  };
  const seen = new Set<string>();
  const ties: Tie[] = [];
  for (const a of all) {
    const candidates = new Set<Entry>();
    for (const name of a.subject.classes) {
      for (const near of neighbours(name))
        for (const b of byClass.get(near) ?? []) candidates.add(b);
    }
    for (const b of candidates) {
      if (b.file === a.file) continue;
      if (
        b.layer !== a.layer ||
        b.specificity !== a.specificity ||
        !nested(a.conditionList, b.conditionList) ||
        !sameParts(a.subject.states, b.subject.states) ||
        !b.atoms.some((atom) => a.atoms.includes(atom)) ||
        !differ(located(a), located(b)) ||
        !together(a.subject, b.subject, groupsOf, groups)
      ) {
        continue;
      }
      // One order per pair: the sheet whose name sorts first is `a`.
      const [first, second] = a.file < b.file ? [a, b] : [b, a];
      const tie = { layer: a.layer, a: located(first), b: located(second) };
      const key = tieKey(tie);
      if (!seen.has(key)) {
        seen.add(key);
        ties.push(tie);
      }
    }
  }
  return ties.sort((x, y) => tieKey(x).localeCompare(tieKey(y)));
}

/**
 * What an area may set on an element of the kit (board KitCss087, frame 6): placement only.
 * Everything else is the look, which only the component's own sheet sets.
 */
export const PLACEMENT = new Set([
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin-block",
  "margin-block-start",
  "margin-block-end",
  "margin-inline",
  "margin-inline-start",
  "margin-inline-end",
  "grid-area",
  "grid-row",
  "grid-row-start",
  "grid-row-end",
  "grid-column",
  "grid-column-start",
  "grid-column-end",
  "flex",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "order",
  "align-self",
  "justify-self",
  "place-self",
  "width",
  "min-width",
  "max-width",
  "inline-size",
  "min-inline-size",
  "max-inline-size",
]);

/**
 * Rules of areas (shell and features) that set the look of a kit element: their subject holds a
 * class of the kit, or a class that stands on a kit component's root element.
 */
export function findRestyles(root: string): Located[] {
  const sheets = readSheets(root);
  const kitClasses = new Set<string>(Object.values(KIT_ROOTS).flat());
  for (const { rules } of sheets) {
    for (const rule of rules) {
      if (!layerOf(rule)?.startsWith("kit.")) continue;
      for (const selector of splitList(rule.selector)) {
        for (const name of subjectOf(selector).classes) kitClasses.add(name);
      }
    }
  }
  const cssClasses = cssClassNames(root);
  const onKit = new Set<string>();
  for (const group of classGroups(root, cssClasses)) {
    if (group.some((name) => kitClasses.has(name))) for (const name of group) onKit.add(name);
  }
  const found: Located[] = [];
  for (const { file, rules } of sheets) {
    for (const rule of rules) {
      const layer = layerOf(rule);
      if (layer !== "shell" && layer !== "features") continue;
      if (rule.context.some((at) => at.startsWith("@keyframes"))) continue;
      for (const selector of splitList(rule.selector)) {
        const { classes } = subjectOf(selector);
        if (!classes.some((name) => kitClasses.has(name) || onKit.has(name))) continue;
        for (const { property, value } of rule.declarations) {
          // Placement is the area's; `revert-layer` hands a state back to the kit.
          if (PLACEMENT.has(property) || property.startsWith("--") || value === "revert-layer") {
            continue;
          }
          const conditions = rule.context.slice(1).join(" ");
          found.push({ file, line: rule.line, conditions, selector, property, value });
        }
      }
    }
  }
  const unique = new Map(found.map((entry) => [restyleKey(entry), entry]));
  return [...unique.values()].sort((x, y) => restyleKey(x).localeCompare(restyleKey(y)));
}
