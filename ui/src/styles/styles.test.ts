import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DARK_SURFACE_LUMINANCE,
  LIGHT_DARK_SURFACE_LUMINANCE,
  LIGHT_SURFACE_LUMINANCE,
} from "../appearance/contrast";
import {
  contrastRatio,
  oklchToLinearRgb,
  perceivedDistance,
  relativeLuminance,
  VISIONS,
} from "../test/contrast";
import { layersOfSheet } from "../test/cssCascade";
import { listCssFiles, parseCss, type StyleRule, stripComments } from "../test/cssParse";

/**
 * Design rules as tests (AICodeGuidelines design/guard-tests.md). Rules that are not tested come
 * back, so each rule of design/principles.md that can be read from the stylesheets is checked here.
 */

// Every stylesheet under src, not only src/styles: areas keep their CSS next to their code
// (features/<area>/...) and must follow the same rules. Names are paths relative to src.
const SRC_DIR = resolve(import.meta.dirname, "..");
const TOKENS_FILE = "styles/tokens.css";
const INDEX_FILE = "styles/index.css";
// public/layers.css: the order, then the kit's two sublayers (board KitCss087, frame 2).
const LAYER_ORDER = [
  "reset",
  "tokens",
  "base",
  "vendor",
  "kit",
  "shell",
  "features",
  "utilities",
  "overrides",
];
const KIT_ORDER = ["kit.parts", "kit.composed"];
const LAYER_STATEMENTS = [`@layer ${LAYER_ORDER.join(", ")}`, `@layer ${KIT_ORDER.join(", ")}`];

const files = listCssFiles(SRC_DIR).map((name) => ({
  name,
  source: readFileSync(resolve(SRC_DIR, name), "utf8"),
}));

const rulesByFile = files.map(({ name, source }) => ({ name, rules: parseCss(source) }));

function allRules(options: { exceptTokens?: boolean } = {}): (StyleRule & { file: string })[] {
  return rulesByFile
    .filter(({ name }) => !(options.exceptTokens === true && name === TOKENS_FILE))
    .flatMap(({ name, rules }) => rules.map((rule) => ({ ...rule, file: name })));
}

/** A value's space-separated parts, not split inside parentheses (nested ones included). */
function topLevelParts(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === " " && depth === 0) {
      if (current !== "") parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current !== "") parts.push(current);
  return parts;
}

function where(rule: { file: string; selector: string }, property: string): string {
  return `${rule.file}: ${rule.selector} { ${property} }`;
}

describe("stylesheet integrity", () => {
  it("finds the stylesheets", () => {
    expect(files.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "styles/base.css",
        "styles/components.css",
        "styles/index.css",
        "styles/reset.css",
        "styles/tokens.css",
        "styles/utilities.css",
      ]),
    );
  });

  it("finds stylesheets in nested folders, such as an area's", () => {
    const dir = mkdtempSync(join(tmpdir(), "kalzit-css-"));
    try {
      mkdirSync(join(dir, "features", "graph"), { recursive: true });
      writeFileSync(join(dir, "features", "graph", "graph.css"), "");
      writeFileSync(join(dir, "top.css"), "");
      writeFileSync(join(dir, "notes.txt"), "");
      expect(listCssFiles(dir)).toEqual(["features/graph/graph.css", "top.css"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(files)("$name has balanced braces and parentheses", ({ source }) => {
    const css = stripComments(source).replace(/"[^"]*"|'[^']*'/g, '""');
    expect(css.split("{").length).toBe(css.split("}").length);
    expect(css.split("(").length).toBe(css.split(")").length);
  });

  it.each(files)("$name has no merge conflict markers", ({ source }) => {
    expect(/^(<{7}|={7}|>{7})/m.test(source)).toBe(false);
  });

  it("declares the layer order before anything else", () => {
    const index = stripComments(files.find(({ name }) => name === INDEX_FILE)?.source ?? "");
    const statements = index
      .trim()
      .split(";")
      .slice(0, 2)
      .map((statement) => statement.trim().replace(/\s+/g, " "));
    expect(statements).toEqual(LAYER_STATEMENTS);
  });

  it("names the layer order in the very first style sheet of the page", () => {
    // Style chunks of shared modules load before styles/index.css; the first sheet that names a
    // layer fixes the order, so index.html links public/layers.css before anything else.
    const ui = resolve(SRC_DIR, "..");
    const layers = stripComments(readFileSync(resolve(ui, "public/layers.css"), "utf8"));
    expect(layers.trim().replace(/\s+/g, " ")).toBe(`${LAYER_STATEMENTS.join("; ")};`);
    const html = readFileSync(resolve(ui, "index.html"), "utf8");
    const first = /<link rel="stylesheet"[^>]*>|<script[^>]*>/.exec(html)?.[0] ?? "";
    expect(first).toBe('<link rel="stylesheet" href="/layers.css" />');
  });

  it("puts every rule of a file into a layer of its place (cascade.test.ts has the map)", () => {
    for (const { name, rules } of rulesByFile) {
      if (name === INDEX_FILE) {
        expect(rules).toHaveLength(0);
        continue;
      }
      const allowed = layersOfSheet(name);
      for (const layer of allowed) {
        expect([...LAYER_ORDER, ...KIT_ORDER]).toContain(layer);
      }
      for (const rule of rules) {
        if (/^@(font-face|property)\b/.test(rule.selector)) continue;
        expect(
          allowed.map((layer) => `@layer ${layer}`),
          `${name}: ${rule.selector}`,
        ).toContain(rule.context[0]);
      }
    }
  });
});

describe("tokens only", () => {
  const LITERAL_COLOR =
    /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(|\b(white|black|red|green|blue|gray|grey|silver|yellow|orange|purple|pink)\b/i;

  it("keeps literal colors in tokens.css", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        expect(LITERAL_COLOR.test(value), where(rule, `${property}: ${value}`)).toBe(false);
      }
    }
  });

  it("takes font weights, layers and radii from tokens", () => {
    const tokenOnly: Record<string, RegExp> = {
      "font-weight": /^var\(--font-weight-[\w-]+\)$/,
      "z-index": /^var\(--z-[\w-]+\)$/,
      "border-radius": /^(0|var\(--radius-[\w-]+\))( (0|var\(--radius-[\w-]+\)))*$/,
    };
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        const pattern = tokenOnly[property];
        if (pattern !== undefined) {
          expect(pattern.test(value), where(rule, `${property}: ${value}`)).toBe(true);
        }
      }
    }
  });

  /*
   * The first and last row of a bordered card or list round with the card's inner radius: with
   * the card's own radius a tint on the row leaves a sliver of the card in each corner. Edge rows
   * are :first-child, :last-child, :only-child and :nth-child(1) / :nth-last-child(1).
   */
  it("rounds the edge rows of a card with the inner radius", () => {
    const EDGE_ROW = /:(first|last|only)-child\b|:nth-(last-)?child\(\s*1\s*\)/;
    const RADIUS = /^border(-[\w-]+)?-radius$/;
    const found = allRules({ exceptTokens: true }).flatMap((rule) =>
      EDGE_ROW.test(rule.selector)
        ? rule.declarations
            .filter(
              ({ property, value }) => RADIUS.test(property) && /var\(--radius-lg\)/.test(value),
            )
            .map(({ property, value }) => where(rule, `${property}: ${value}`))
        : [],
    );
    expect(found).toEqual([]);
  });

  it("takes spacing from tokens", () => {
    const SPACING = /^(margin|padding|gap|row-gap|column-gap)(-[\w-]+)?$/;
    const part = /^(0|auto|var\(--space-[\w-]+\)|calc\(.*var\(--space-[\w-]+\).*\))$/;
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        if (SPACING.test(property)) {
          for (const piece of topLevelParts(value)) {
            expect(part.test(piece), where(rule, `${property}: ${value}`)).toBe(true);
          }
        }
      }
    }
  });

  it("takes font sizes from tokens", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        if (property === "font-size") {
          expect(
            /^(var\(--font-size-[\w-]+\)|100%|\d*\.?\d+em)$/.test(value),
            where(rule, `${property}: ${value}`),
          ).toBe(true);
        }
      }
    }
  });

  it("draws the focus ring only from the focus token", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        if (property === "outline") {
          expect(value, where(rule, property)).toBe("var(--focus-outline)");
        }
        expect(
          ["outline-color", "outline-style", "outline-width"],
          where(rule, property),
        ).not.toContain(property);
      }
    }
  });

  it("styles focus only for :focus-visible (or :focus-within), never plain :focus", () => {
    for (const rule of allRules()) {
      expect(/:focus(?![-\w])/.test(rule.selector), rule.selector).toBe(false);
    }
  });

  it("rings a group only for keyboard focus inside it (:has(:focus-visible)), not :focus-within", () => {
    // :focus-within also matches a click into a drop zone or a button inside it.
    for (const rule of allRules()) {
      if (!/:focus-within\b/.test(rule.selector)) {
        continue;
      }
      for (const { property } of rule.declarations) {
        expect(
          /^(outline|box-shadow|border(-[\w-]+)?)$/.test(property),
          where(rule, property),
        ).toBe(false);
      }
    }
  });

  it("tints invalid fields only on the sign-in pages", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      if (!/\[aria-invalid/.test(rule.selector)) {
        continue;
      }
      for (const { property, value } of rule.declarations) {
        if (/^background(-color)?$/.test(property) && /--danger-bg\b/.test(value)) {
          expect(rule.file, where(rule, property)).toBe("auth/auth.css");
          expect(rule.selector.startsWith(".access "), where(rule, property)).toBe(true);
        }
      }
    }
  });

  it("defines the one switch only in the kit's switch sheet, and no second one", () => {
    const switchRules = allRules().filter((rule) => /\.settings-switch\b/.test(rule.selector));
    expect(switchRules.length).toBeGreaterThan(0);
    for (const rule of switchRules) {
      expect(rule.file, rule.selector).toBe("components/switch.css");
    }
    // A knob of its own is a second switch component with its own sizes.
    for (const rule of allRules()) {
      expect(/[\w-]+-switch__knob\b/.test(rule.selector), where(rule, "selector")).toBe(false);
    }
  });

  // UIP-11: on and off differ by the track's fill, not only by the knob's side and a step of grey.
  it("draws the switch on as a track in the text color and off as a sunken track", () => {
    const declared = (selector: string) =>
      allRules().find((rule) => rule.selector.split(/,\s*/).includes(selector))?.declarations;
    expect(declared(".settings-switch")).toEqual(
      expect.arrayContaining([
        { property: "background-color", value: "var(--bg-surface)" },
        { property: "--switch-line", value: "var(--border-strong)" },
        { property: "--switch-knob", value: "var(--text-muted)" },
      ]),
    );
    expect(declared(".settings-switch:checked")).toEqual(
      expect.arrayContaining([
        { property: "background-color", value: "var(--text)" },
        { property: "--switch-knob", value: "var(--bg-raised)" },
      ]),
    );
    // One look in every theme: no theme draws a switch of its own.
    const themed = allRules().filter(
      (rule) => /\.settings-switch\b/.test(rule.selector) && rule.selector.includes("data-theme"),
    );
    expect(themed.map((rule) => rule.selector)).toEqual([]);
  });

  // WCAG 2.2, 2.5.8: a pointer target is at least 24 px. Drawings that stay smaller get a
  // transparent frame up to it, inside the element's box, so a click and a measurement agree.
  it("takes the switch and the small controls to the least pointer target", () => {
    const tokens = new Map(
      (rulesByFile.find(({ name }) => name === TOKENS_FILE)?.rules ?? [])
        .filter((rule) => rule.selector === ":root")
        .flatMap((rule) => rule.declarations.map((d) => [d.property, d.value] as const)),
    );
    const rem = (name: string) => Number(/^([\d.]+)rem$/.exec(tokens.get(name) ?? "")?.[1]);
    expect(rem("--size-target-min") * 16).toBeGreaterThanOrEqual(24);
    // The switch's drawing is smaller than the target; its frame is the difference.
    expect(rem("--size-switch-height")).toBeLessThan(rem("--size-target-min"));
    expect(tokens.get("--space-switch-pad")).toBe(
      "calc((var(--size-target-min) - var(--size-switch-height)) / 2)",
    );
    // A chip's remove mark is an icon; with the frame on both sides it reaches the target.
    expect(tokens.get("--space-target-pad")).toBe("var(--space-1)");
    expect(rem("--icon-size") + 2 * rem("--space-1")).toBeGreaterThanOrEqual(
      rem("--size-target-min"),
    );
    const declared = (selector: string) =>
      allRules().find((rule) => rule.selector === selector)?.declarations;
    // The switch: the frame all around, pulled back at the sides only, so it takes the width of
    // its pill and a row of the least target's height; the ring keeps one distance to the pill.
    expect(declared(".settings-switch")).toEqual(
      expect.arrayContaining([
        { property: "box-sizing", value: "content-box" },
        { property: "height", value: "var(--size-switch-height)" },
        { property: "border", value: "var(--space-switch-pad) solid transparent" },
        { property: "margin", value: "0 var(--space-switch-pull)" },
        { property: "border-radius", value: "var(--radius-pill)" },
        { property: "background-clip", value: "padding-box" },
      ]),
    );
    expect(tokens.get("--space-switch-pull")).toBe("calc(-1 * var(--space-switch-pad))");
    expect(declared(".settings-switch:focus-visible")).toContainEqual({
      property: "outline-offset",
      value: "calc(var(--focus-ring-offset) - var(--space-switch-pad))",
    });
    // A small drawing: the frame all around, pulled back by the same margin.
    expect(declared(".target-pad")).toEqual(
      expect.arrayContaining([
        { property: "box-sizing", value: "content-box" },
        { property: "border", value: "var(--space-target-pad) solid transparent" },
        { property: "margin", value: "var(--space-target-pull)" },
        { property: "background-clip", value: "padding-box" },
      ]),
    );
    expect(tokens.get("--space-target-pull")).toBe("calc(-1 * var(--space-target-pad))");
    // A check box answers on the label around it, which is a row of the least target's height.
    expect(declared(".check-target")).toEqual(
      expect.arrayContaining([
        { property: "min-width", value: "var(--size-target-min)" },
        { property: "min-height", value: "var(--size-target-min)" },
      ]),
    );
    expect(declared('label:has(> input[type="checkbox"], > input[type="radio"])')).toContainEqual({
      property: "min-height",
      value: "var(--size-target-min)",
    });
  });

  // The accent swatches stand --space-2 apart in every density, also where the room around two
  // circles is wider than that (comfortable), where a negative gap would fall back to none.
  it("keeps the accent circles one step apart in every density", () => {
    const px = (value: string) => {
      const match = /^([\d.]+)(rem|px)$/.exec(value);
      return Number(match?.[1]) * (match?.[2] === "rem" ? 16 : 1);
    };
    const tokens = new Map(
      (rulesByFile.find(({ name }) => name === TOKENS_FILE)?.rules ?? []).flatMap((rule) =>
        rule.declarations.map((d) => [`${rule.selector} ${d.property}`, d.value] as const),
      ),
    );
    const root = (name: string) => tokens.get(`:root ${name}`) ?? "";
    expect(root("--space-swatch-gap")).toBe(
      "max(0px, calc(var(--space-2) - 2 * var(--space-swatch-pad)))",
    );
    expect(root("--space-swatch-squeeze")).toBe(
      "min(0px, calc(var(--space-2) / 2 - var(--space-swatch-pad)))",
    );
    expect(root("--space-swatch-pull")).toBe(
      "calc(-1 * var(--space-swatch-pad) - var(--space-swatch-squeeze))",
    );
    const swatch = allRules().find((rule) => rule.selector === ".settings-swatch");
    expect(swatch?.declarations).toContainEqual({
      property: "margin-inline",
      value: "var(--space-swatch-squeeze)",
    });
    const step = px(root("--space-2"));
    const circle = px(root("--size-swatch"));
    const heights = [
      root("--control-height"),
      tokens.get('[data-density="compact"] --control-height') ?? "",
      tokens.get('[data-density="comfortable"] --control-height') ?? "",
    ].map(px);
    for (const height of heights) {
      expect(height, "a density's control height").toBeGreaterThan(circle);
      const pad = (height - circle) / 2;
      const gap = Math.max(0, step - 2 * pad);
      const squeeze = Math.min(0, step / 2 - pad);
      // Between two circles: the room on both sides, the two squeezes and the gap.
      expect(2 * pad + 2 * squeeze + gap, `control height ${height}px`).toBeCloseTo(step);
    }
  });

  it("keeps a key nobody trusts out of the danger color", () => {
    for (const rule of allRules()) {
      if (!/data-trusted="false"/.test(rule.selector)) {
        continue;
      }
      for (const { value } of rule.declarations) {
        expect(/--danger\b|--danger-/.test(value), rule.selector).toBe(false);
      }
    }
  });
});

describe("no accent frames for states", () => {
  // From design/guard-tests.md.
  const STATE =
    /\.(active|selected|sel|current|on|checked|picked|now|today|focused|is-selected|is-editing|recording|running|live|playing)\b|--(active|selected|current|checked)\b|:checked|:hover|:active|:focus(-visible|-within)?\b|\[aria-(selected|current|pressed|checked|expanded)/;
  const FRAME = /^(border(-[\w-]+)?|outline(-color)?|box-shadow)$/;
  // The outline of an SVG mark (a cell, a slice) is its stroke; a state must not color it either.
  const STATE_FRAME = /^(border(-[\w-]+)?|outline(-color)?|box-shadow|stroke)$/;
  const ACCENT =
    /--(accent(-strong|-soft|-text|-hover)?|on-accent|success(-[\w-]+)?|warning(-[\w-]+)?|danger(-[\w-]+)?|info(-[\w-]+)?|tone(-[\w-]+)?|brand-[\w-]+)\b/;
  // Brand colors belong inside data source logos only: never in a state, frame or not.
  const BRAND = /--brand-[\w-]+\b/;

  /** Every declaration that colors a hovered, focused, selected or current element by brand. */
  function brandInStates(rules: (StyleRule & { file?: string })[]): string[] {
    return rules.flatMap((rule) =>
      STATE.test(rule.selector)
        ? rule.declarations
            .filter(({ value }) => BRAND.test(value))
            .map(({ property, value }) => `${rule.selector} { ${property}: ${value} }`)
        : [],
    );
  }

  it("uses no brand color for any state", () => {
    expect(brandInStates(allRules())).toEqual([]);
  });

  it("catches brand colors in state rules, frames and fills alike", () => {
    const sample = parseCss(
      '@layer components { .a:hover { background: var(--brand-mongodb); } .b[aria-current="page"] { border-color: var(--brand-neo4j); } .kind-logo[data-logo="x"] { color: var(--brand-x); } }',
    );
    expect(brandInStates(sample)).toEqual([
      ".a:hover { background: var(--brand-mongodb) }",
      '.b[aria-current="page"] { border-color: var(--brand-neo4j) }',
    ]);
    expect(ACCENT.test("var(--brand-postgresql)")).toBe(true);
  });

  it("frames no hovered, focused, selected or current element in an accent or status color", () => {
    for (const rule of allRules()) {
      if (!STATE.test(rule.selector)) {
        continue;
      }
      for (const { property, value } of rule.declarations) {
        if (STATE_FRAME.test(property)) {
          expect(ACCENT.test(value), where(rule, `${property}: ${value}`)).toBe(false);
        }
      }
    }
  });

  it("counts BEM state modifiers and SVG strokes", () => {
    expect(STATE.test(".heatmap__cell--active")).toBe(true);
    expect(STATE.test(".picker__card--current .picker__name")).toBe(true);
    expect(STATE.test(".gauge__track")).toBe(false);
    expect(STATE_FRAME.test("stroke")).toBe(true);
    expect(ACCENT.test("var(--tone-critical)")).toBe(true);
  });

  it("puts status colors into text, icons and fills, never frames", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        if (FRAME.test(property) && property !== "box-shadow") {
          // Threshold tones (--tone, --tone-ok, ...) are status colors as well.
          expect(/--(success|warning|danger|info|tone)\b/.test(value), where(rule, property)).toBe(
            false,
          );
        }
      }
    }
  });

  it("draws no colored bar on the left anywhere", () => {
    const LEFT = /^border-(left|inline-start)(-color|-width|-style)?$/;
    for (const rule of allRules()) {
      if (/\bblockquote\b/.test(rule.selector)) {
        continue;
      }
      for (const { property, value } of rule.declarations) {
        expect(LEFT.test(property) && value !== "0", where(rule, `${property}: ${value}`)).toBe(
          false,
        );
        if (property === "box-shadow") {
          // An inset shadow with a horizontal offset is a left bar in disguise.
          expect(/inset\s+-?\d/.test(value), where(rule, `${property}: ${value}`)).toBe(false);
        }
      }
    }
  });
});

describe("scrollbars", () => {
  const WIDE = "@media screen and (width > 48rem)";

  it("gives every box the thin scrollbar from the tokens, stronger under the pointer", () => {
    const base = rulesByFile.find(({ name }) => name === "styles/base.css")?.rules ?? [];
    const plain = base.find((rule) => rule.selector === "*" && rule.context.length === 1);
    expect(plain?.declarations).toEqual([
      { property: "scrollbar-width", value: "var(--scrollbar-width)" },
      { property: "scrollbar-color", value: "var(--scrollbar-thumb) var(--scrollbar-track)" },
    ]);
    const hover = base.find((rule) => rule.selector === ":hover" && rule.context.length === 1);
    expect(hover?.declarations).toEqual([
      {
        property: "scrollbar-color",
        value: "var(--scrollbar-thumb-hover) var(--scrollbar-track)",
      },
    ]);
  });

  it("never hides a scrollbar and colors none outside the tokens", () => {
    for (const rule of allRules()) {
      for (const { property, value } of rule.declarations) {
        if (property === "scrollbar-width") {
          expect(value, where(rule, `${property}: ${value}`)).not.toBe("none");
        }
        if (property === "scrollbar-color" && value !== "auto") {
          expect(value, where(rule, `${property}: ${value}`)).toMatch(
            /^var\(--scrollbar-[\w-]+\) var\(--scrollbar-track\)$/,
          );
        }
      }
    }
  });

  it("scrolls the main area next to the sidebar, with a stable gutter, and the document elsewhere", () => {
    const components =
      rulesByFile.find(({ name }) => name === "styles/components.css")?.rules ?? [];
    const wide = (selector: string) =>
      components.find((rule) => rule.selector === selector && rule.context.includes(WIDE))
        ?.declarations ?? [];
    expect(wide(".shell")).toContainEqual({ property: "height", value: "100dvh" });
    const main = wide(".shell__main");
    expect(main).toContainEqual({ property: "overflow", value: "auto" });
    expect(main).toContainEqual({ property: "scrollbar-gutter", value: "stable" });
    // Anchor jumps land below the sticky bars in the main area, as they did in the document.
    expect(main.some((d) => d.property === "scroll-padding-block-start")).toBe(true);
  });

  it("reserves a gutter only in the main area next to the sidebar", () => {
    // Pages that scroll as a whole (sign-in, setup, help, public links, the app on a phone)
    // keep even margins on both sides; phones draw overlay scrollbars.
    const gutters = allRules().filter((rule) =>
      rule.declarations.some((d) => d.property === "scrollbar-gutter"),
    );
    expect(gutters.map((rule) => [rule.selector, rule.context.at(-1)])).toEqual([
      [".shell__main", WIDE],
    ]);
  });
});

describe("small screens", () => {
  // The shell's two sheets: the open drawer stands in shellUx.css, after the peek it must win
  // over (both in the layer shell, so the file order decides).
  const rules = rulesByFile
    .filter(({ name }) => name === "styles/components.css" || name === "shell/shellUx.css")
    .flatMap(({ rules: inFile }) => inFile);
  const inMedia = (media: string, selector: string) =>
    rules.find((rule) => rule.selector === selector && rule.context.includes(media))
      ?.declarations ?? [];

  it("turns the sidebar into a drawer from the left, hidden while closed (board MobileNav)", () => {
    const drawer = inMedia("@media (max-width: 48rem)", ".shell__sidebar");
    expect(drawer).toContainEqual({ property: "position", value: "fixed" });
    expect(drawer).toContainEqual({ property: "translate", value: "-100% 0" });
    expect(drawer).toContainEqual({ property: "visibility", value: "hidden" });
    expect(drawer).toContainEqual({
      property: "width",
      value: "min(20rem, 100% - var(--sidebar-rail-width))",
    });
    const open = inMedia(
      "@media (max-width: 48rem)",
      '.shell[data-drawer="open"] > .shell__sidebar',
    );
    expect(open).toContainEqual({ property: "translate", value: "0 0" });
    expect(open).toContainEqual({ property: "visibility", value: "visible" });
    // The navigation keeps the column's own layout in the drawer and scrolls in itself.
    const nav = inMedia("@media (max-width: 48rem)", ".shell__nav");
    expect(nav.some((d) => d.property.startsWith("overflow") || d.property === "display")).toBe(
      false,
    );
  });

  it("uses the compact page padding for the whole single-column layout", () => {
    const main = inMedia("@media (max-width: 48rem)", ".shell__main");
    expect(main.some((d) => d.property === "padding")).toBe(true);
    // Layout belongs to 48rem: no narrower query hides navigation labels any more.
    const phone = rules
      .filter((rule) => rule.context.includes("@media (max-width: 25rem)"))
      .map((rule) => rule.selector);
    expect(phone).toEqual([]);
  });

  it("lets long navigation labels shrink with the sidebar: entries truncate, sub-pages wrap", () => {
    const base = (selector: string) =>
      rules
        .filter(
          (rule) =>
            rule.context.length === 1 &&
            rule.selector.split(",").some((part) => part.trim() === selector),
        )
        .flatMap((rule) => rule.declarations);
    for (const grid of [".shell__nav-list", ".nav-sub", ".nav-sub__group", ".nav-sub__list"]) {
      expect(base(grid), grid).toContainEqual({
        property: "grid-template-columns",
        value: "minmax(0, 1fr)",
      });
    }
    const sublink = rules.find((rule) => rule.selector === ".nav-sublink")?.declarations ?? [];
    expect(sublink).toContainEqual({ property: "white-space", value: "normal" });
    expect(sublink).toContainEqual({ property: "padding-block", value: "var(--space-1)" });
    expect(sublink).toContainEqual({ property: "line-height", value: "var(--line-height-tight)" });
    const label = base(".nav-link__label");
    expect(label).toContainEqual({ property: "text-overflow", value: "ellipsis" });
    expect(label).toContainEqual({ property: "min-width", value: "0" });
  });

  it("keeps groups and their chevrons in the drawer as in the column", () => {
    const narrow = rules.filter(
      (rule) =>
        rule.context.includes("@media (max-width: 48rem)") &&
        rule.selector
          .split(",")
          .some((part) =>
            [".nav-group", ".nav-sub", ".shell__nav-list", ".nav-group__toggle"].includes(
              part.trim(),
            ),
          ),
    );
    expect(narrow.flatMap((rule) => rule.declarations)).not.toContainEqual({
      property: "display",
      value: "none",
    });
    expect(narrow.flatMap((rule) => rule.declarations)).not.toContainEqual({
      property: "display",
      value: "contents",
    });
  });

  it("sets group headings apart from links with a divider and weight, not color", () => {
    // Owner decision 2026-11-22: a hairline above each group and its name in normal case,
    // semibold, instead of small capitals that did not read as headings.
    const declarationsOf = (selector: string) =>
      rules.filter((rule) => rule.selector === selector).flatMap((rule) => rule.declarations);
    const title = declarationsOf(".nav-sub__title");
    expect(title).toContainEqual({ property: "font-weight", value: "var(--font-weight-semibold)" });
    expect(title).toContainEqual({ property: "color", value: "var(--text-muted)" });
    expect(declarationsOf(".nav-sub__group")).toContainEqual({
      property: "border-block-start",
      value: "var(--border-width) solid var(--border)",
    });
  });

  it("hides the rail's labels and the account name visually only, keeping them as names", () => {
    const declarationsFor = (selector: string) =>
      rules
        .filter((rule) =>
          rule.selector
            .split(",")
            .map((part) => part.replace(/\s+/g, " ").trim())
            .includes(selector),
        )
        .flatMap((rule) => rule.declarations);
    for (const selector of [
      '.shell[data-sidebar="collapsed"] .nav-link__label',
      '.shell[data-sidebar="collapsed"] .user-button__text',
    ]) {
      const declarations = declarationsFor(selector);
      expect(declarations, selector).toContainEqual({ property: "clip-path", value: "inset(50%)" });
      expect(
        declarations.some((d) => d.property === "display" && d.value === "none"),
        selector,
      ).toBe(false);
    }
  });

  it("shows the navigation's labels on phones, where the drawer has room for them", () => {
    expect(inMedia("@media (max-width: 25rem)", ".nav-link__label")).toEqual([]);
    expect(inMedia("@media (max-width: 48rem)", ".nav-link__label")).toEqual([]);
  });
});

describe("motion and typography", () => {
  const LAYOUT =
    /\b(width|height|margin|padding|top|left|right|bottom|inset|font-size|all|grid-template|grid|flex-basis|flex|gap|min-width|max-width|inline-size|block-size|line-height|letter-spacing|border-width|aspect-ratio)\b/;
  const ANIMATED = /^(transition|transition-property|animation|animation-name|will-change)$/;

  /** Every declaration that animates a layout property, as "selector { property: value }". */
  function layoutAnimations(rules: (StyleRule & { file?: string })[]): string[] {
    const found: string[] = [];
    for (const rule of rules) {
      // Keyframes animate whatever they declare.
      const keyframes = rule.context.some((context) => context.startsWith("@keyframes"));
      for (const { property, value } of rule.declarations) {
        if (
          (ANIMATED.test(property) && LAYOUT.test(value)) ||
          (keyframes && LAYOUT.test(property))
        ) {
          found.push(`${rule.selector} { ${property}: ${value} }`);
        }
      }
    }
    return found;
  }

  it("animates no layout properties", () => {
    expect(layoutAnimations(allRules())).toEqual([]);
  });

  it("catches layout properties in transitions, animation hints and keyframes", () => {
    const sample = parseCss(
      "@layer components { .a { transition: line-height 1s, color 1s; } .b { will-change: letter-spacing; transition: background-color 1s; } @keyframes grow { to { aspect-ratio: 2; color: red; } } }",
    );
    expect(layoutAnimations(sample).map((found) => found.split(" { ")[1])).toEqual([
      "transition: line-height 1s, color 1s }",
      "will-change: letter-spacing }",
      "aspect-ratio: 2 }",
    ]);
  });

  it("uses duration tokens, which drop to zero for reduced motion", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      for (const { property, value } of rule.declarations) {
        if (property.startsWith("transition") || property.startsWith("animation")) {
          expect(/\d+m?s\b/.test(value), where(rule, `${property}: ${value}`)).toBe(false);
        }
      }
    }
    const reduced = rulesByFile
      .find(({ name }) => name === TOKENS_FILE)
      ?.rules.filter((rule) => rule.context.some((c) => c.includes("prefers-reduced-motion")));
    const zeroed = reduced?.flatMap((rule) =>
      rule.declarations.map((d) => `${d.property}: ${d.value}`),
    );
    expect(zeroed).toEqual([
      "--duration-fast: 0ms",
      "--duration-normal: 0ms",
      "--duration-sidebar: 0ms",
      "--duration-icon-press: 0ms",
      "--duration-icon-short: 0ms",
      "--duration-icon-draw: 0ms",
      "--duration-icon: 0ms",
      "--duration-icon-step: 0ms",
      "--duration-icon-glint: 0ms",
      "--duration-icon-long: 0ms",
      "--duration-icon-stagger-short: 0ms",
      "--duration-icon-stagger: 0ms",
      "--duration-pulse: 0ms",
      "--duration-spin: 0ms",
    ]);
    // Each zeroing block must come after the block that declares the duration, or it loses.
    const tokenRules = rulesByFile.find(({ name }) => name === TOKENS_FILE)?.rules ?? [];
    for (const rule of reduced ?? []) {
      for (const { property } of rule.declarations) {
        const declared = tokenRules.findLastIndex(
          (r) =>
            r.selector === ":root" &&
            r.context.length === 1 &&
            r.declarations.some((d) => d.property === property),
        );
        expect(tokenRules.indexOf(rule), property).toBeGreaterThan(declared);
      }
    }
  });

  it("turns off ligatures wherever the mono font is used", () => {
    for (const rule of allRules({ exceptTokens: true })) {
      const mono = rule.declarations.some(
        (d) => d.property === "font-family" && d.value.includes("--font-mono"),
      );
      if (mono) {
        expect(
          rule.declarations.some(
            (d) => d.property === "font-variant-ligatures" && d.value === "none",
          ),
          rule.selector,
        ).toBe(true);
      }
    }
  });

  it("dims nothing with opacity, which would take text below AA", () => {
    for (const rule of allRules()) {
      for (const { property, value } of rule.declarations) {
        if (property === "opacity") {
          expect(Number(value), where(rule, `${property}: ${value}`)).toBe(1);
        }
      }
    }
  });

  it("never blocks the user's text zoom", () => {
    for (const rule of allRules()) {
      for (const { property, value } of rule.declarations) {
        if (property.endsWith("text-size-adjust")) {
          expect(value, where(rule, property)).not.toBe("none");
        }
      }
    }
  });

  it("loads nothing from other hosts", () => {
    for (const { name, source } of files) {
      expect(remoteLoads(source), name).toEqual([]);
    }
  });

  it("catches remote loads in url() and in @import, in any case", () => {
    for (const source of [
      '.a { background: url("https://example.com/a.png"); }',
      ".a { background: URL(//example.com/a.png); }",
      '@import "https://example.com/a.css";',
      "@import '//example.com/a.css';",
      '@IMPORT "HTTPS://example.com/a.css";',
      "@import url(https://example.com/a.css);",
      '.a { background: image-set("https://example.com/a.png" 1x, "./a2.png" 2x); }',
      ".a { background: -webkit-IMAGE-SET('//example.com/a.png' 1x); }",
      '.a { background: image-set(url("https://example.com/a.png") 1x); }',
    ]) {
      expect(remoteLoads(source), source).toHaveLength(1);
    }
    expect(remoteLoads('@import "./tokens.css"; .a { background: url("./a.png"); }')).toEqual([]);
    expect(
      remoteLoads('.a { background: image-set("./a.png" 1x, "a2.png" type("image/png")); }'),
    ).toEqual([]);
  });

  it("loads fonts only from the bundled, licensed files declared in tokens.css", () => {
    const disk = {
      exists: existsSync,
      list: (dir: string) => (existsSync(dir) ? readdirSync(dir) : []),
    };
    expect(fontViolations(files, disk)).toEqual([]);
  });

  it("catches every way a font could break the bundling rule", () => {
    const fonts = resolve(SRC_DIR, "assets/fonts");
    const disk = {
      exists: (path: string) => resolve(path) === resolve(fonts, "a.woff2"),
      list: () => ["OFL-a.txt"],
    };
    const face = (body: string, at = "@font-face") =>
      `@layer tokens { ${at} { font-family: "A"; ${body} } }`;
    const good = 'font-display: swap; src: url("../assets/fonts/a.woff2") format("woff2");';
    const check = (name: string, source: string) => fontViolations([{ name, source }], disk);
    const notBundled = (url: string) =>
      `styles/tokens.css: font file ${url} is not a bundled woff2 under src/assets/fonts`;

    expect(check(TOKENS_FILE, face(good))).toEqual([]);
    expect(check(TOKENS_FILE, face('font-display: swap; src: local("Arial");'))).toEqual([]);
    // A: a face outside tokens.css; B: the same, spelled in capitals.
    expect(check("features/x/x.css", face(good))).toEqual([
      "features/x/x.css: @font-face outside styles/tokens.css",
    ]);
    expect(check("features/x/x.css", face(good, "@FONT-FACE"))).toEqual([
      "features/x/x.css: @font-face outside styles/tokens.css",
    ]);
    // C, D: no swap.
    expect(check(TOKENS_FILE, face('src: url("../assets/fonts/a.woff2");'))).toEqual([
      "styles/tokens.css: @font-face without font-display: swap",
    ]);
    expect(
      check(TOKENS_FILE, face('font-display: block; src: url("../assets/fonts/a.woff2");')),
    ).toEqual(["styles/tokens.css: @font-face without font-display: swap"]);
    // E: files that are not bundled woff2.
    for (const url of [
      "https://fonts.example.com/a.woff2",
      "//fonts.example.com/a.woff2",
      "/assets/fonts/a.woff2",
      "data:font/woff2;base64,AAAA",
      "../assets/a.woff2",
      "../assets/fonts/b.woff2",
      "../assets/fonts/a.ttf",
    ]) {
      expect(check(TOKENS_FILE, face(`font-display: swap; src: url("${url}");`)), url).toEqual([
        notBundled(url),
      ]);
    }
    // F: a second src or font-display would win over the first one.
    expect(check(TOKENS_FILE, face(`${good} src: url("../assets/fonts/a.woff2");`))).toEqual([
      "styles/tokens.css: @font-face declares src more than once",
    ]);
    expect(check(TOKENS_FILE, face(`${good} font-display: swap;`))).toEqual([
      "styles/tokens.css: @font-face declares font-display more than once",
    ]);
    // G: url() in capitals.
    expect(
      check(TOKENS_FILE, face('font-display: swap; src: URL("data:font/woff2;base64,AAAA");')),
    ).toEqual([notBundled("data:font/woff2;base64,AAAA")]);
    // H: no license next to the file; I: no license in the release bundle.
    const publicDir = resolve(SRC_DIR, "../public/licenses/fonts");
    const noLicense = {
      ...disk,
      list: (dir: string) => (dir === fonts ? ["OFL-b.txt", "README.md"] : ["OFL-a.txt"]),
    };
    expect(fontViolations([{ name: TOKENS_FILE, source: face(good) }], noLicense)).toEqual([
      "styles/tokens.css: font file ../assets/fonts/a.woff2 has no license file next to it",
    ]);
    const notShipped = {
      ...disk,
      list: (dir: string) => (dir === publicDir ? ["OFL-b.txt"] : ["OFL-a.txt"]),
    };
    expect(fontViolations([{ name: TOKENS_FILE, source: face(good) }], notShipped)).toEqual([
      "styles/tokens.css: font file ../assets/fonts/a.woff2 has no license in public/licenses/fonts",
    ]);
  });

  it("gives the fallback faces the measured metrics of the bundled faces", () => {
    // Measured with fontTools (see the comment at the fallback faces in tokens.css).
    const measured: Record<string, Record<string, string>> = {
      '"Instrument Sans Fallback"': {
        "size-adjust": "102.8%",
        "ascent-override": "94.4%",
        "descent-override": "24.3%",
      },
      '"Newsreader Fallback"': {
        "size-adjust": "96.7%",
        "ascent-override": "76%",
        "descent-override": "27.4%",
      },
    };
    const tokens = rulesByFile.find(({ name }) => name === TOKENS_FILE)?.rules ?? [];
    for (const [family, metrics] of Object.entries(measured)) {
      const face = tokens.find(
        (rule) =>
          rule.selector === "@font-face" &&
          rule.declarations.some((d) => d.property === "font-family" && d.value === family),
      );
      for (const [property, value] of Object.entries(metrics)) {
        expect(
          face?.declarations.find((d) => d.property === property)?.value,
          `${family} ${property}`,
        ).toBe(value);
      }
    }
  });

  it("sizes menus and the rail's flyout from the menu tokens", () => {
    const rules = rulesByFile.find(({ name }) => name === "styles/components.css")?.rules ?? [];
    const widths = rules
      .filter((rule) => [".menu", ".nav-flyout"].includes(rule.selector))
      .flatMap((rule) => rule.declarations)
      .filter((d) => /^(min-|max-)?width$/.test(d.property));
    expect(widths.length).toBeGreaterThan(0);
    for (const { property, value } of widths) {
      expect(value, property).toMatch(/var\(--size-menu-(min|max)\)/);
    }
  });

  // The browser's own placeholder grey is below 4.5:1 in dark and on sunken fields.
  it("colors every placeholder from the placeholder token, at full opacity", () => {
    const placeholders = allRules().filter((rule) => /::placeholder\b/.test(rule.selector));
    const global = placeholders.find(
      (rule) => rule.file === "styles/base.css" && rule.selector === "::placeholder",
    );
    expect(global?.declarations).toEqual([
      { property: "color", value: "var(--text-placeholder)" },
      { property: "opacity", value: "1" },
    ]);
    // No field brings a placeholder color of its own.
    for (const rule of placeholders) {
      for (const { property, value } of rule.declarations) {
        if (property === "color") {
          expect(value, where(rule, property)).toBe("var(--text-placeholder)");
        }
      }
    }
  });

  it("colors native check boxes and radios with the text color", () => {
    const rules = rulesByFile.find(({ name }) => name === "styles/base.css")?.rules ?? [];
    for (const type of ["checkbox", "radio"]) {
      const rule = rules.find((r) =>
        r.selector.split(",").some((part) => part.trim() === `input[type="${type}"]`),
      );
      expect(rule?.declarations, type).toContainEqual({
        property: "accent-color",
        value: "var(--text)",
      });
    }
  });

  it("sets a legend flush with the labels of single fields", () => {
    const rules = rulesByFile.find(({ name }) => name === "styles/reset.css")?.rules ?? [];
    const legend = rules.find((rule) =>
      rule.selector.split(",").some((part) => part.trim() === "legend"),
    );
    expect(legend?.declarations).toContainEqual({ property: "padding", value: "0" });
  });
});

describe("icons in motion", () => {
  const NO_PREFERENCE = /prefers-reduced-motion:\s*no-preference/;
  const REDUCE = /prefers-reduced-motion:\s*reduce/;

  /** Whether a declaration sets an animation going (a name other than none). */
  function starts({ property, value }: { property: string; value: string }): boolean {
    return (property === "animation" || property === "animation-name") && value !== "none";
  }

  /** Whether a declaration moves something: an animation, a transition or a press's scale. */
  function moves(declaration: { property: string; value: string }): boolean {
    const { property, value } = declaration;
    return (
      starts(declaration) ||
      (property.startsWith("transition") && value !== "none") ||
      (property === "scale" && value !== "none")
    );
  }

  const selectors = (selector: string) => selector.split(/,(?![^(]*\))/).map((s) => s.trim());

  it("stops every animation for reduced motion", () => {
    const rules = allRules();
    const stopped = new Set(
      rules
        .filter((rule) => rule.context.some((c) => REDUCE.test(c)))
        .filter((rule) =>
          rule.declarations.some(
            (d) =>
              (d.property === "animation" || d.property === "animation-name") && d.value === "none",
          ),
        )
        .flatMap((rule) => selectors(rule.selector)),
    );
    // Durations the tokens set to 0ms for reduced motion: an animation timed by one of them ends
    // at once on its last frame (the sidebar's peek slide, whose end its script waits for).
    const zeroed = new Set(
      rules
        .filter((rule) => rule.file === TOKENS_FILE && rule.context.some((c) => REDUCE.test(c)))
        .flatMap((rule) => rule.declarations)
        .filter((d) => d.value === "0ms")
        .map((d) => d.property),
    );
    const timedByZeroed = (rule: { declarations: { property: string; value: string }[] }) =>
      rule.declarations.filter(starts).every(({ value }) => {
        const duration = /var\((--duration-[\w-]+)\)/.exec(value)?.[1];
        return duration !== undefined && zeroed.has(duration);
      });
    const running = rules.flatMap((rule) => {
      if (rule.context.some((c) => c.startsWith("@keyframes"))) return [];
      if (!rule.declarations.some(starts)) return [];
      // Declared only when the person has no preference, or stopped by a reduced-motion rule.
      if (rule.context.some((c) => NO_PREFERENCE.test(c))) return [];
      if (timedByZeroed(rule)) return [];
      return selectors(rule.selector).filter((selector) => !stopped.has(selector));
    });
    expect(running).toEqual([]);
  });

  it("moves an icon only on hover, keyboard focus, a press, a change of state or loading", () => {
    const TRIGGER = /:hover|:focus-visible|:active|\[data-play\]|\[aria-busy="true"\]|\.icon--busy/;
    const unprompted = allRules().flatMap((rule) => {
      if (!/icon__(part|body)/.test(rule.selector)) return [];
      if (!rule.declarations.some(moves)) return [];
      const inside = rule.context.some((c) => NO_PREFERENCE.test(c));
      // A press transitions the icon's scale back and forth; everything else needs its trigger.
      const press = rule.declarations.every((d) => d.property.startsWith("transition"));
      return inside && (press || TRIGGER.test(rule.selector)) ? [] : [where(rule, "moves")];
    });
    expect(unprompted).toEqual([]);
  });

  const TABLE_OR_LIST =
    /(^|[\s>+~(,])(table|thead|tbody|tr|td|th|ul|ol|li|dl|dd|p)(?=$|[\s>+~:.[),])|\[role="(grid|treegrid|row|gridcell|tree|treeitem|list|listitem|listbox|option)"\]/;

  it("keeps icons in tables, lists and running text still", () => {
    const inLists = allRules().flatMap((rule) =>
      /icon/.test(rule.selector) &&
      rule.declarations.some(moves) &&
      selectors(rule.selector).some((selector) => TABLE_OR_LIST.test(selector))
        ? [where(rule, "moves")]
        : [],
    );
    expect(inLists).toEqual([]);
    // And a stop that wins over every trigger (they are wrapped in :where()), after all of them.
    const motion = allRules().filter(
      (rule) =>
        rule.file === "styles/components.css" &&
        rule.context.some((c) => NO_PREFERENCE.test(c)) &&
        /icon__part/.test(rule.selector),
    );
    const stop = motion.at(-1);
    expect(stop?.declarations).toEqual([
      { property: "animation-name", value: "none" },
      { property: "scale", value: "none" },
    ]);
    for (const context of [
      "table",
      '[role="grid"]',
      '[role="tree"]',
      '[role="menu"]',
      "main li",
      "p",
    ]) {
      expect(stop?.selector).toContain(context);
    }
    // Loading may turn anywhere: the stop leaves busy icons alone.
    expect(stop?.selector).toContain('.icon:not(.icon--busy, [aria-busy="true"] > .icon)');
    const loading = loadingRule();
    for (const rule of motion.slice(0, -1)) {
      if (sameRule(rule, loading)) continue;
      expect(rule.selector, rule.selector).toMatch(/^:where\(/);
    }
  });

  /** The rule that turns refresh while its button is busy. */
  function loadingRule() {
    const found = allRules().filter(
      (rule) =>
        rule.file === "styles/components.css" &&
        /aria-busy/.test(rule.selector) &&
        rule.declarations.some((d) => d.property === "animation"),
    );
    expect(found).toHaveLength(1);
    return found[0];
  }

  /** `allRules()` hands out fresh copies, so a rule is found again by where it stands, not by reference. */
  function sameRule(
    a: { file: string; selector: string; context: readonly string[] } | undefined,
    b: { file: string; selector: string; context: readonly string[] } | undefined,
  ): boolean {
    return (
      a !== undefined &&
      b !== undefined &&
      a.file === b.file &&
      a.selector === b.selector &&
      a.context.join(" | ") === b.context.join(" | ")
    );
  }

  /** Specificity as [ids, classes, elements]; :where counts nothing, :is and :not their largest. */
  function specificity(selector: string): [number, number, number] {
    const largest = (list: string) =>
      selectors(list)
        .map(specificity)
        .reduce((a, b) => (compare(a, b) >= 0 ? a : b), [0, 0, 0] as [number, number, number]);
    const total: [number, number, number] = [0, 0, 0];
    let rest = selector;
    // Functional pseudo-classes first, innermost argument lists included.
    for (;;) {
      const match = /:(where|is|not)\(/.exec(rest);
      if (match === null) break;
      let depth = 0;
      let end = match.index + match[0].length;
      for (; end < rest.length; end++) {
        if (rest[end] === "(") depth++;
        if (rest[end] === ")") {
          if (depth === 0) break;
          depth--;
        }
      }
      const inner = rest.slice(match.index + match[0].length, end);
      if (match[1] !== "where") {
        const [a, b, c] = largest(inner);
        total[0] += a;
        total[1] += b;
        total[2] += c;
      }
      rest = `${rest.slice(0, match.index)} ${rest.slice(end + 1)}`;
    }
    rest = rest.replace(/\[[^\]]*\]/g, () => {
      total[1]++;
      return " ";
    });
    total[0] += (rest.match(/#[\w-]+/g) ?? []).length;
    total[1] += (rest.match(/\.[\w-]+|:(?!:)[\w-]+(\([^)]*\))?/g) ?? []).length;
    total[2] += (rest.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length;
    return total;
  }

  function compare(a: readonly number[], b: readonly number[]): number {
    for (let i = 0; i < 3; i++) {
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  }

  it("reads specificity like the browser", () => {
    expect(specificity(".icon__part")).toEqual([0, 1, 0]);
    expect(specificity(":where(.a .b:hover) .icon__part")).toEqual([0, 1, 0]);
    expect(specificity(':is(button[aria-busy="true"] > .icon, .x)[data-motion="spin"] .y')).toEqual(
      [0, 4, 1],
    );
    expect(specificity(".icon:not(.a, [b] > .c) :is(.d, .e)")).toEqual([0, 4, 0]);
    expect(specificity("main li")).toEqual([0, 0, 2]);
  });

  it("turns refresh in eight facet steps, 800 ms a turn, after a short wait, over every timing", () => {
    const loading = loadingRule();
    expect(loading?.declarations).toEqual([
      {
        property: "animation",
        value: "icon-spin var(--duration-spin) steps(8, end) var(--duration-normal) infinite",
      },
    ]);
    const tokens = rulesByFile.find(({ name }) => name === TOKENS_FILE)?.rules ?? [];
    const spin = tokens
      .filter((rule) => rule.selector === ":root" && rule.context.length === 1)
      .flatMap((rule) => rule.declarations)
      .filter((d) => d.property === "--duration-spin");
    expect(spin.map((d) => d.value)).toEqual(["0.8s"]);
    // Every other rule that sets an icon part's timing loses to it, by specificity or by order.
    const rules = allRules().filter((rule) => rule.file === "styles/components.css");
    const at = rules.findIndex((rule) => sameRule(rule, loading));
    expect(at).toBeGreaterThanOrEqual(0);
    const own = specificity(loading?.selector ?? "");
    const timing = /^animation(-duration|-timing-function|-delay)?$/;
    const beaten = rules.flatMap((rule, index) => {
      if (index === at || !/\.icon__part\s*$/.test(rule.selector)) return [];
      if (!rule.declarations.some((d) => timing.test(d.property))) return [];
      const order = compare(own, specificity(rule.selector));
      return order > 0 || (order === 0 && at > index) ? [] : [rule.selector];
    });
    expect(beaten).toEqual([]);
  });

  it("plays the check and the star only on a change of state, never on hover or focus", () => {
    const hovers = allRules().filter(
      (rule) =>
        /icon__part/.test(rule.selector) &&
        /:hover|:focus-visible/.test(rule.selector) &&
        rule.declarations.some(starts),
    );
    expect(hovers.length).toBeGreaterThan(0);
    for (const rule of hovers) {
      expect(rule.selector, rule.selector).toContain(
        '.icon:not([data-motion="draw"], [data-motion="fill"])',
      );
    }
  });

  it("moves the shell's icons only for its navigation entries, not every sidebar button", () => {
    // Icon motions only: the sidebar's own peek slide (shellUx.css) moves the whole box.
    const shell = allRules().filter(
      (rule) =>
        /shell__sidebar/.test(rule.selector) &&
        /\.icon\b/.test(rule.selector) &&
        rule.declarations.some(starts),
    );
    expect(shell).toHaveLength(1);
    expect(shell[0]?.selector).toMatch(/:is\(\.nav-link, \.nav-group__toggle\)/);
    expect(shell[0]?.selector).not.toMatch(/a\[href\]|\bbutton\b/);
  });

  it("animates icons only with transforms and the check's stroke, never layout or color", () => {
    const keyframes = allRules().filter((rule) =>
      rule.context.some((c) => c.startsWith("@keyframes icon-")),
    );
    expect(keyframes.length).toBeGreaterThan(0);
    const allowed = new Set(["transform", "stroke-dashoffset"]);
    const other = keyframes.flatMap((rule) =>
      rule.declarations
        .filter((d) => !allowed.has(d.property))
        .map((d) => `${rule.context.at(-1)} ${d.property}`),
    );
    expect(other).toEqual([]);
    const transitions = allRules().flatMap((rule) =>
      /icon__(part|body)/.test(rule.selector)
        ? rule.declarations
            .filter((d) => d.property.startsWith("transition"))
            .filter((d) => !/^scale\b/.test(d.value))
            .map((d) => where(rule, `${d.property}: ${d.value}`))
        : [],
    );
    expect(transitions).toEqual([]);
  });

  it("catches an icon trigger in a table and a layout keyframe", () => {
    const sample = parseCss(
      '@layer components { @media (prefers-reduced-motion: no-preference) { :where(td .button:hover) .icon__part { animation-name: icon-lift; } :where([role="row"] a:hover) .icon__part { animation-name: icon-lift; } :where(.toolbar .button:hover) .icon__part { animation-name: icon-lift; } } }',
    );
    const found = sample.filter((rule) =>
      selectors(rule.selector).some((selector) => TABLE_OR_LIST.test(selector)),
    );
    expect(found.map((rule) => rule.selector)).toEqual([
      ":where(td .button:hover) .icon__part",
      ':where([role="row"] a:hover) .icon__part',
    ]);
  });
});

describe("disclosures", () => {
  // The components the stylesheets style: every module under src except tests.
  function components(dir: string): { name: string; text: string }[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "test" ? [] : components(path);
      }
      return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)
        ? [{ name: basename(path), text: readFileSync(path, "utf8") }]
        : [];
    });
  }

  /**
   * The opening `<details>` and `<summary>` tags of a module with their attributes, read up to
   * the `>` that closes the tag: one inside an attribute (`onToggle={() => ...}`, a string) does
   * not end it.
   */
  function openingTags(text: string): { tag: string; attributes: string }[] {
    const tags: { tag: string; attributes: string }[] = [];
    for (const match of text.matchAll(/<(details|summary)\b/g)) {
      let depth = 0;
      let quote = "";
      let end = (match.index ?? 0) + match[0].length;
      for (; end < text.length; end++) {
        const char = text[end];
        if (quote !== "") {
          if (char === quote) quote = "";
        } else if (char === '"' || char === "'" || char === "`") {
          quote = char;
        } else if (char === "{") {
          depth++;
        } else if (char === "}") {
          depth--;
        } else if (char === ">" && depth === 0) {
          break;
        }
      }
      tags.push({
        tag: match[1] ?? "",
        attributes: text.slice((match.index ?? 0) + match[0].length, end),
      });
    }
    return tags;
  }

  /**
   * The class names of a tag: every word of `className="..."`, or every word of the string
   * literals in `className={...}` (a ternary or template names all its classes there). Undefined
   * without a className.
   */
  function classNames(attributes: string): string[] | undefined {
    const at = /\bclassName=/.exec(attributes);
    if (at === null) return undefined;
    const rest = attributes.slice(at.index + at[0].length);
    let source = /^"([^"]*)"/.exec(rest)?.[1];
    if (source === undefined) {
      // The expression up to its closing brace, then the text of its string literals; the
      // placeholders of a template are left out.
      let depth = 0;
      let end = 0;
      for (; end < rest.length; end++) {
        if (rest[end] === "{") depth++;
        if (rest[end] === "}" && --depth === 0) break;
      }
      source = [...rest.slice(0, end).matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)]
        .map((m) =>
          m
            .slice(1)
            .join(" ")
            .replace(/\$\{[^}]*\}/g, " "),
        )
        .join(" ");
    }
    return source.split(/\s+/).filter((word) => /^[a-zA-Z][\w-]*$/.test(word));
  }

  /**
   * Summaries that keep the browser's triangle: a summary with a class of its own needs a rule of
   * one of its classes, or of its details' class, that hides the WebKit marker, and one that sets
   * `list-style: none`, which removes the `::marker` of Firefox. `disclosure` is such a class.
   */
  function bareMarkers(
    modules: readonly { name: string; text: string }[],
    rules: readonly StyleRule[],
  ): string[] {
    const names = (rule: StyleRule) => rule.selector;
    const markerRules = rules
      .filter((rule) => rule.selector.includes("::-webkit-details-marker"))
      .map(names);
    const listStyleRules = rules
      .filter((rule) =>
        rule.declarations.some(
          (d) => /^list-style(-type)?$/.test(d.property) && /\bnone\b/.test(d.value),
        ),
      )
      .map(names);
    const mentions = (selectors: string[], name: string) =>
      selectors.some((selector) => new RegExp(`\\.${name}(?![\\w-])`).test(selector));
    const hides = (classes: string[], kind: string[]) => classes.some((c) => mentions(kind, c));
    const found: string[] = [];
    for (const { name, text } of modules) {
      let details: string[] = [];
      for (const { tag, attributes } of openingTags(text)) {
        const classes = classNames(attributes);
        if (tag === "details") {
          details = classes ?? [];
          continue;
        }
        if (classes === undefined) continue;
        const own = [...classes, ...details];
        if (!hides(own, markerRules) || !hides(own, listStyleRules)) {
          found.push(`${name}: <summary className="${classes.join(" ")}">`);
        }
      }
    }
    return found;
  }

  it("draws no browser triangle on a summary with a class of its own", () => {
    expect(bareMarkers(components(SRC_DIR), allRules())).toEqual([]);
  });

  it("catches a classed summary that keeps the triangle", () => {
    const rules = parseCss(
      [
        ".menu > summary { list-style: none; } .menu > summary::-webkit-details-marker { display: none; }",
        ".tool { list-style: none; } .tool::-webkit-details-marker { display: none; }",
        ".disclosure { list-style: none; } .disclosure::-webkit-details-marker { display: none; }",
        ".half::-webkit-details-marker { display: none; }",
      ].join(" "),
    );
    const check = (text: string) => bareMarkers([{ name: "x.tsx", text }], rules);
    expect(check('<summary className="row">A</summary>')).toEqual([
      'x.tsx: <summary className="row">',
    ]);
    expect(check('<summary className="row disclosure">A</summary>')).toEqual([]);
    expect(check("<summary>A</summary>")).toEqual([]);
    expect(check('<summary className="tool">A</summary>')).toEqual([]);
    expect(check('<details className="menu"><summary className="b">A</summary>')).toEqual([]);
    // Without list-style the Firefox marker stays.
    expect(check('<summary className="half">A</summary>')).toEqual([
      'x.tsx: <summary className="half">',
    ]);
    // A class from an expression, and a `>` inside an attribute before it.
    expect(check("<summary className={open ? `row is-open` : 'row'}>A</summary>")).toEqual([
      'x.tsx: <summary className="row is-open row">',
    ]);
    expect(check('<summary onClick={() => go(a > b)} className="row">A</summary>')).toEqual([
      'x.tsx: <summary className="row">',
    ]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the JSX under test holds a template
    expect(check("<summary className={`tool ${extra}`}>A</summary>")).toEqual([]);
  });
});

/** Every url() or @import of a stylesheet that reaches another host (a scheme or `//`). */
function remoteLoads(source: string): string[] {
  const css = stripComments(source);
  const remote = /^\s*["']?\s*([a-z][\w+.-]*:|\/\/)/i;
  const found: string[] = [];
  for (const [, target = ""] of css.matchAll(/url\(([^)]*)\)/gi)) {
    if (remote.test(target)) found.push(`url(${target})`);
  }
  for (const [, target = ""] of css.matchAll(/@import\s+("[^"]*"|'[^']*')/gi)) {
    if (remote.test(target)) found.push(`@import ${target}`);
  }
  // image-set() also takes plain strings as image addresses (url() inside it is caught above).
  for (const [, inner = ""] of css.matchAll(/image-set\(((?:[^()]|\([^()]*\))*)\)/gi)) {
    for (const [target] of inner.replace(/url\([^)]*\)/gi, "").matchAll(/"[^"]*"|'[^']*'/g)) {
      if (remote.test(target)) found.push(`image-set ${target}`);
    }
  }
  return found;
}

/**
 * Fonts are bundled with the app (the server runs offline): faces only in tokens.css, each with
 * one font-display: swap and one src, each file a woff2 under src/assets/fonts that exists, with
 * its family's license (OFL-<family>.txt) next to it and in public/licenses/fonts, which ships in
 * the release. The file system is injectable so the guard itself can be tested.
 */
function fontViolations(
  sheets: { name: string; source: string }[],
  disk: { exists: (path: string) => boolean; list: (dir: string) => string[] },
): string[] {
  const fontsDir = resolve(SRC_DIR, "assets/fonts");
  const publicDir = resolve(SRC_DIR, "../public/licenses/fonts");
  const found: string[] = [];
  for (const { name, source } of sheets) {
    for (const rule of parseCss(source)) {
      if (rule.selector.toLowerCase() !== "@font-face") {
        continue;
      }
      if (name !== TOKENS_FILE) {
        found.push(`${name}: @font-face outside ${TOKENS_FILE}`);
        continue;
      }
      const all = (property: string) =>
        rule.declarations.filter((d) => d.property === property).map((d) => d.value);
      for (const property of ["src", "font-display"]) {
        if (all(property).length > 1) {
          found.push(`${name}: @font-face declares ${property} more than once`);
        }
      }
      if (all("font-display").at(-1)?.toLowerCase() !== "swap") {
        found.push(`${name}: @font-face without font-display: swap`);
      }
      for (const src of all("src")) {
        for (const [, url = ""] of src.matchAll(/url\(\s*["']?([^"')]*)["']?\s*\)/gi)) {
          const path = resolve(SRC_DIR, dirname(name), url);
          const bundled =
            url.startsWith(".") &&
            url.endsWith(".woff2") &&
            dirname(path) === fontsDir &&
            disk.exists(path);
          if (!bundled) {
            found.push(`${name}: font file ${url} is not a bundled woff2 under src/assets/fonts`);
            continue;
          }
          // OFL-instrument-sans.txt covers instrument-sans-*.woff2.
          const file = basename(path);
          const covers = (license: string) => {
            const family = /^OFL-(.+)\.txt$/.exec(license)?.[1];
            return (
              family !== undefined &&
              (file.startsWith(`${family}-`) || file.startsWith(`${family}.`))
            );
          };
          if (!disk.list(fontsDir).some(covers)) {
            found.push(`${name}: font file ${url} has no license file next to it`);
          } else if (!disk.list(publicDir).some(covers)) {
            found.push(`${name}: font file ${url} has no license in public/licenses/fonts`);
          }
        }
      }
    }
  }
  return found;
}

describe("contrast in every theme", () => {
  const tokenRules = rulesByFile.find(({ name }) => name === TOKENS_FILE)?.rules ?? [];

  // Every top-level block of the selector, in file order: areas append their tokens in blocks of
  // their own, and those are checked like the first.
  function declarationsOf(selector: string): Map<string, string> {
    const rules = tokenRules.filter((r) => r.selector === selector && r.context.length === 1);
    return new Map(rules.flatMap((rule) => rule.declarations.map((d) => [d.property, d.value])));
  }

  // The base tokens and the default sides of the neutral ones (Light and Dark).
  const base = new Map([
    ...declarationsOf(":root"),
    ...declarationsOf(':root, [data-light="light"]'),
    ...declarationsOf(':root, [data-dark="dark"]'),
  ]);
  const contrast = declarationsOf(':root[data-theme="contrast"]');

  // The theme variants (board Themes): each replaces one side of the neutral tokens. Light and
  // Dark are the default sides themselves.
  const LIGHT_VARIANTS = ["paper", "calcite"] as const;
  const DARK_VARIANTS = ["graphite", "night"] as const;
  const variants = [
    { name: "light", tokens: base, scheme: "light" as const, own: new Map<string, string>() },
    { name: "dark", tokens: base, scheme: "dark" as const, own: new Map<string, string>() },
    ...LIGHT_VARIANTS.map((name) => {
      const own = declarationsOf(`[data-light="${name}"]`);
      return { name, tokens: new Map([...base, ...own]), scheme: "light" as const, own };
    }),
    ...DARK_VARIANTS.map((name) => {
      const own = declarationsOf(`[data-dark="${name}"]`);
      return { name, tokens: new Map([...base, ...own]), scheme: "dark" as const, own };
    }),
  ];

  // The neutral tokens a variant may change: surfaces, text, lines, focus and the monochrome
  // chart colors, plus the warning threshold on the light side (it would fall below 3:1 on the
  // sunken surfaces of the light variants otherwise). Everything else is the scheme's.
  const SIDE_TOKENS = [
    "bg",
    "bg-surface",
    "bg-raised",
    "bg-hover",
    "bg-active",
    "border",
    "border-strong",
    "text",
    "text-muted",
    "focus-ring",
    "chart-mono",
    "chart-mono-compare",
    "tone-warn",
  ];

  it("composes the neutral tokens from a light and a dark side", () => {
    // The formatter may wrap a long value inside its parentheses.
    const tidy = (map: Map<string, string>) =>
      new Map(
        [...map].map(([key, value]) => [key, value.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")")]),
      );
    const root = tidy(declarationsOf(":root"));
    const preview = tidy(declarationsOf(":root [data-light], :root [data-dark]"));
    for (const name of SIDE_TOKENS) {
      const composed = `light-dark(var(--light-${name}), var(--dark-${name}))`;
      expect(root.get(`--${name}`), name).toBe(composed);
      // A preview tile composes them again from its own side.
      expect(preview.get(`--${name}`), name).toBe(composed);
    }
    expect([...preview.keys()].sort()).toEqual(SIDE_TOKENS.map((name) => `--${name}`).sort());
    expect(declarationsOf(":root [data-light]").get("color-scheme")).toBe("light");
    expect(declarationsOf(":root [data-dark]").get("color-scheme")).toBe("dark");
  });

  it("defines both default sides completely", () => {
    for (const side of ["light", "dark"] as const) {
      const own = declarationsOf(`:root, [data-${side}="${side}"]`);
      expect([...own.keys()].sort(), side).toEqual(
        SIDE_TOKENS.map((name) => `--${side}-${name}`).sort(),
      );
    }
  });

  it("changes only the neutral tokens in a variant, and every one of them", () => {
    for (const variant of variants.slice(2)) {
      const side = variant.scheme;
      // The dark variants keep the dark warning threshold; the light ones need their own.
      const expected = SIDE_TOKENS.filter((name) => side === "light" || name !== "tone-warn").map(
        (name) => `--${side}-${name}`,
      );
      expect([...variant.own.keys()].sort(), variant.name).toEqual(expected.sort());
      for (const value of variant.own.values()) {
        expect(value, variant.name).toMatch(/^oklch\([^()]*\)$/);
      }
    }
  });

  // The vetted accent colors of the appearance settings, each over the base tokens and over
  // every variant.
  const ACCENT_NAMES = ["copper", "blue", "teal", "green", "violet", "rose", "amber", "graphite"];
  const accentThemes = ACCENT_NAMES.flatMap((accent) => {
    const tokens = declarationsOf(
      `:root:not([data-theme="contrast"])[data-accent="${accent}"], :root:not([data-theme="contrast"]) [data-accent="${accent}"]`,
    );
    return variants.map((variant) => ({
      name: `${accent} accent (${variant.name})`,
      tokens: new Map([...variant.tokens, ...tokens]),
      scheme: variant.scheme,
      accentTokens: tokens.size,
    }));
  });

  it("defines every vetted accent completely", () => {
    for (const theme of accentThemes) {
      expect(theme.accentTokens, theme.name).toBe(6);
    }
  });

  // light and dark use the base tokens with a fixed scheme; system uses them with either scheme.
  // The variants are the base tokens with one side replaced.
  const themes = [
    ...variants.map(({ name, tokens, scheme }) => ({ name, tokens, scheme })),
    { name: "contrast (light system)", tokens: new Map([...base, ...contrast]), scheme: "light" },
    { name: "contrast (dark system)", tokens: new Map([...base, ...contrast]), scheme: "dark" },
    // High contrast has no variants: a variant chosen underneath must not weaken it.
    ...variants.slice(2).map(({ name, tokens, scheme }) => ({
      name: `contrast over ${name}`,
      tokens: new Map([...tokens, ...contrast]),
      scheme,
    })),
    ...accentThemes,
  ] as const;

  function splitTopLevel(value: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let current = "";
    for (const char of value) {
      if (char === "(") depth++;
      if (char === ")") depth--;
      if (char === "," && depth === 0) {
        parts.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    parts.push(current.trim());
    return parts;
  }

  function resolveColor(
    tokens: Map<string, string>,
    scheme: "light" | "dark",
    name: string,
  ): string {
    let value = tokens.get(name);
    for (let guard = 0; value !== undefined && guard < 10; guard++) {
      const lightDark = /^light-dark\((.*)\)$/.exec(value);
      if (lightDark !== null) {
        const [light, dark] = splitTopLevel(lightDark[1] ?? "");
        value = scheme === "light" ? light : dark;
        continue;
      }
      const reference = /^var\((--[\w-]+)\)$/.exec(value);
      if (reference !== null) {
        value = tokens.get(reference[1] ?? "");
        continue;
      }
      return value;
    }
    throw new Error(`cannot resolve ${name}`);
  }

  const TEXT = 4.5;
  const UI = 3;
  const pairs: [foreground: string, backgrounds: string[], minimum: number][] = [
    [
      "--text",
      ["--bg", "--bg-surface", "--bg-raised", "--bg-hover", "--bg-active", "--danger-bg"],
      TEXT,
    ],
    ["--text-muted", ["--bg", "--bg-surface", "--bg-raised", "--bg-hover", "--bg-active"], TEXT],
    // A placeholder sits on every background a field can have (raised, sunken, the canvas).
    [
      "--text-placeholder",
      ["--bg", "--bg-surface", "--bg-raised", "--bg-hover", "--bg-active"],
      TEXT,
    ],
    ["--accent-text", ["--bg", "--bg-surface", "--bg-raised", "--danger-bg"], TEXT],
    ["--on-accent", ["--accent", "--accent-hover"], TEXT],
    ["--on-accent-busy", ["--accent-busy"], TEXT],
    ["--danger-text", ["--bg", "--bg-surface", "--bg-raised", "--danger-bg"], TEXT],
    ["--success-text", ["--bg", "--bg-surface", "--bg-raised", "--success-bg"], TEXT],
    ["--warning-text", ["--bg", "--bg-surface", "--bg-raised", "--warning-bg"], TEXT],
    ["--info-text", ["--bg", "--bg-surface", "--bg-raised", "--info-bg"], TEXT],
    ["--text", ["--success-bg", "--warning-bg", "--info-bg"], TEXT],
    // Non-text UI that carries meaning: input borders, the focus ring, the primary button fill.
    ["--border-strong", ["--bg", "--bg-surface", "--bg-raised"], UI],
    ["--focus-ring", ["--bg", "--bg-surface", "--bg-raised", "--bg-hover", "--bg-active"], UI],
    ["--accent", ["--bg", "--bg-surface", "--bg-raised"], UI],
    // Threshold states are marks on the panel surfaces (gauge arcs, bars, cells, large values).
    ...["--tone-ok", "--tone-warn", "--tone-critical"].map(
      (name) => [name, ["--bg", "--bg-surface", "--bg-raised"], UI] as [string, string[], number],
    ),
    // Text sits on the tinted fills of colored stats and table cells.
    ...["--text", "--text-muted"].map(
      (name) =>
        [
          name,
          [
            "--tone-ok-bg",
            "--tone-warn-bg",
            "--tone-critical-bg",
            ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `--chart-${n}-bg`),
          ],
          TEXT,
        ] as [string, string[], number],
    ),
    // Chart series are meaningful marks on the panel surfaces, the monochrome ones too.
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(
      (n) =>
        [`--chart-${n}`, ["--bg", "--bg-surface", "--bg-raised"], UI] as [string, string[], number],
    ),
    ...["--chart-mono", "--chart-mono-compare"].map(
      (name) => [name, ["--bg", "--bg-surface", "--bg-raised"], UI] as [string, string[], number],
    ),
    // The ramps of the colour schemes are series colours as well.
    ...["gyr", "blues", "grays"].flatMap((ramp) =>
      [1, 2, 3, 4, 5].map(
        (n) =>
          [`--ramp-${ramp}-${n}`, ["--bg", "--bg-surface", "--bg-raised"], UI] as [
            string,
            string[],
            number,
          ],
      ),
    ),
    // Labels on pie slices: the label color of each series and tone on its own fill.
    ...[
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`--chart-${n}-on`, `--chart-${n}`]),
      ["--tone-ok-on", "--tone-ok"],
      ["--tone-warn-on", "--tone-warn"],
      ["--tone-critical-on", "--tone-critical"],
      ["--tone-neutral-on", "--border-strong"],
    ].map(([on, fill]) => [on, [fill], TEXT] as [string, string[], number]),
    // A series or tone color as text, such as a bar gauge's value in its bar's color.
    ...[
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `--chart-${n}-text`),
      "--tone-ok-text",
      "--tone-warn-text",
      "--tone-critical-text",
    ].map(
      (name) => [name, ["--bg", "--bg-surface", "--bg-raised"], TEXT] as [string, string[], number],
    ),
  ];

  // Chart series must be told apart by everyone: every pair at least SERIES_APART and series that
  // usually sit next to each other at least NEIGHBOURS_APART, under normal vision and the three
  // common deficiencies (perceivedDistance: OKLab distance x100 after simulation).
  const SERIES_APART = 6;
  const NEIGHBOURS_APART = 12;
  // The monochrome look: the comparison line reads as quieter than the main line, and the hatch
  // under a lone series stays visible, denser in high contrast.
  for (const theme of themes) {
    it(`sets the comparison line apart and keeps the hatch visible (${theme.name})`, () => {
      const main = resolveColor(theme.tokens, theme.scheme, "--chart-mono");
      const compare = resolveColor(theme.tokens, theme.scheme, "--chart-mono-compare");
      expect(contrastRatio(main, compare)).toBeGreaterThanOrEqual(1.5);
      const contrast = theme.name.startsWith("contrast");
      expect(Number(theme.tokens.get("--chart-hatch-alpha"))).toBeGreaterThanOrEqual(
        contrast ? 0.8 : 0.4,
      );
      expect(Number(theme.tokens.get("--chart-hatch-width"))).toBeGreaterThanOrEqual(
        contrast ? 1.5 : 1,
      );
    });
  }

  // A custom accent is checked against the surfaces it has the least contrast on over every
  // variant (appearance/contrast.ts and server/src/appearance.rs): the sunken surface of Paper and
  // the cards of Night. Those must stay the binding ones, so a color valid once stays valid in
  // every variant.
  it("pins the custom accent's reference surfaces to the tokens", () => {
    const surfaces = ["--bg", "--bg-surface", "--bg-raised"];
    const luminances = (scheme: "light" | "dark") =>
      variants
        .filter((variant) => variant.scheme === scheme)
        .flatMap((variant) =>
          surfaces.map((name) =>
            relativeLuminance(oklchToLinearRgb(resolveColor(variant.tokens, scheme, name))),
          ),
        );
    expect(Math.min(...luminances("light"))).toBeCloseTo(LIGHT_SURFACE_LUMINANCE, 4);
    expect(Math.max(...luminances("dark"))).toBeCloseTo(DARK_SURFACE_LUMINANCE, 4);
    // Accents saved before the variants were checked against Light and Dark alone; they keep
    // that check (decision 2), so its surfaces are pinned to those two themes' tokens.
    const plain = (scheme: "light" | "dark") =>
      surfaces.map((name) => relativeLuminance(oklchToLinearRgb(resolveColor(base, scheme, name))));
    expect(Math.min(...plain("light"))).toBeCloseTo(LIGHT_DARK_SURFACE_LUMINANCE.light, 4);
    expect(Math.max(...plain("dark"))).toBeCloseTo(LIGHT_DARK_SURFACE_LUMINANCE.dark, 4);
  });

  for (const scheme of ["light", "dark"] as const) {
    it(`keeps chart series distinguishable for every color vision (${scheme})`, () => {
      const series = [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
        resolveColor(base, scheme, `--chart-${n}`),
      );
      const tooClose: string[] = [];
      for (const vision of VISIONS) {
        for (let i = 0; i < series.length; i++) {
          for (let j = i + 1; j < series.length; j++) {
            const distance = perceivedDistance(series[i] ?? "", series[j] ?? "", vision);
            const minimum = j === i + 1 ? NEIGHBOURS_APART : SERIES_APART;
            if (distance < minimum) {
              tooClose.push(
                `${vision} chart-${i + 1}/chart-${j + 1}: ${distance.toFixed(1)} < ${minimum}`,
              );
            }
          }
        }
      }
      expect(tooClose).toEqual([]);
    });
  }

  // The variants keep the series of their scheme (checked above for each scheme); threshold
  // states and the heat ramp are checked in every variant, since the warning threshold and the
  // surfaces change. Threshold states must be told apart without color vision too; they also
  // carry a name for screen readers, but on the screen the color is what shows the state.
  for (const { name: variant, tokens, scheme } of variants) {
    it(`keeps the series of the scheme in the ${variant} variant`, () => {
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
        expect(resolveColor(tokens, scheme, `--chart-${n}`)).toBe(
          resolveColor(base, scheme, `--chart-${n}`),
        );
      }
    });

    it(`keeps threshold states distinguishable for every color vision (${variant})`, () => {
      const states = ["ok", "warn", "critical"].map((name) =>
        resolveColor(tokens, scheme, `--tone-${name}`),
      );
      const tooClose: string[] = [];
      for (const vision of VISIONS) {
        for (let i = 0; i < states.length; i++) {
          for (let j = i + 1; j < states.length; j++) {
            const distance = perceivedDistance(states[i] ?? "", states[j] ?? "", vision);
            if (distance < NEIGHBOURS_APART) {
              tooClose.push(`${vision} ${i}/${j}: ${distance.toFixed(1)}`);
            }
          }
        }
      }
      expect(tooClose).toEqual([]);
    });

    it(`grows the heat ramp steadily away from the surface (${variant})`, () => {
      const surface = resolveColor(tokens, scheme, "--bg-surface");
      const ramp = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => resolveColor(tokens, scheme, `--heat-${n}`));
      const contrast = ramp.map((color) => contrastRatio(color, surface));
      for (let i = 1; i < contrast.length; i++) {
        expect(contrast[i] ?? 0, `heat-${i + 1} after heat-${i}`).toBeGreaterThan(
          contrast[i - 1] ?? 0,
        );
      }
      // The strongest step is a mark that must stand out like a series color.
      expect(contrast.at(-1) ?? 0).toBeGreaterThanOrEqual(UI);
      for (const vision of VISIONS) {
        for (let i = 1; i < ramp.length; i++) {
          expect(
            perceivedDistance(ramp[i] ?? "", ramp[i - 1] ?? "", vision),
            `${vision} heat-${i}/heat-${i + 1}`,
          ).toBeGreaterThanOrEqual(SERIES_APART);
        }
      }
    });
  }

  for (const theme of themes) {
    it(`meets AA in the ${theme.name} theme`, () => {
      const failures: string[] = [];
      for (const [foreground, backgrounds, minimum] of pairs) {
        for (const background of backgrounds) {
          const ratio = contrastRatio(
            resolveColor(theme.tokens, theme.scheme, foreground),
            resolveColor(theme.tokens, theme.scheme, background),
          );
          if (ratio < minimum) {
            failures.push(`${foreground} on ${background}: ${ratio.toFixed(2)} < ${minimum}`);
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }

  /*
   * Scrollbars: the thumb is the text color at low alpha (or a solid token in high contrast),
   * painted over the surface the box sits on. At rest it is calm but never invisible; under the
   * pointer it reaches the 3:1 of meaningful non-text UI.
   */
  const SCROLLBAR_REST = 1.8;
  const encode = (linear: number) =>
    linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
  const decode = (encoded: number) =>
    encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;

  /** The thumb's contrast on a surface: an alpha mix is composited like the browser, in sRGB. */
  function thumbContrast(theme: (typeof themes)[number], token: string, background: string) {
    const surface = resolveColor(theme.tokens, theme.scheme, background);
    const value = theme.tokens.get(token) ?? "";
    const mix = /^color-mix\(in oklch, var\((--[\w-]+)\) ([\d.]+)%, transparent\)$/.exec(value);
    if (mix === null) {
      return contrastRatio(resolveColor(theme.tokens, theme.scheme, token), surface);
    }
    const alpha = Number(mix[2]) / 100;
    const fg = oklchToLinearRgb(resolveColor(theme.tokens, theme.scheme, mix[1] ?? ""));
    const bg = oklchToLinearRgb(surface);
    const over = (f: number, b: number) => decode(alpha * encode(f) + (1 - alpha) * encode(b));
    const thumb = relativeLuminance({
      r: over(fg.r, bg.r),
      g: over(fg.g, bg.g),
      b: over(fg.b, bg.b),
    });
    const ground = relativeLuminance(bg);
    const [light, dark] = thumb > ground ? [thumb, ground] : [ground, thumb];
    return (light + 0.05) / (dark + 0.05);
  }

  it("defines the scrollbar tokens: thin, a transparent track, the thumb from the text color", () => {
    expect(base.get("--scrollbar-width")).toBe("thin");
    expect(base.get("--scrollbar-track")).toBe("transparent");
    expect(base.get("--scrollbar-thumb")).toMatch(/^color-mix\(in oklch, var\(--text\) /);
    expect(base.get("--scrollbar-thumb-hover")).toMatch(/^color-mix\(in oklch, var\(--text\) /);
  });

  for (const theme of themes) {
    it(`shows the scrollbar thumb, calm at rest and clear under the pointer, in the ${theme.name} theme`, () => {
      const failures: string[] = [];
      for (const background of ["--bg", "--bg-surface", "--bg-raised"]) {
        const rest = thumbContrast(theme, "--scrollbar-thumb", background);
        const hover = thumbContrast(theme, "--scrollbar-thumb-hover", background);
        if (rest < SCROLLBAR_REST) {
          failures.push(`thumb on ${background}: ${rest.toFixed(2)} < ${SCROLLBAR_REST}`);
        }
        if (hover < UI || hover <= rest) {
          failures.push(`hovered thumb on ${background}: ${hover.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it("computes known ratios correctly", () => {
    expect(contrastRatio("oklch(0% 0 0)", "oklch(100% 0 0)")).toBeCloseTo(21, 1);
    expect(contrastRatio("oklch(100% 0 0)", "oklch(100% 0 0)")).toBeCloseTo(1, 5);
  });
});
