import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  findRestyles,
  findTies,
  KIT_ROOTS,
  kitComponentsWithClassName,
  type Located,
  layerOf,
  layerProblems,
  layersOfSheet,
  longhands,
  readSheets,
  restyleKey,
  specificity,
  subjectOf,
  type Tie,
  tieKey,
} from "../test/cssCascade";
import baseline from "./cascadeBaseline.json";

/**
 * The cascade guard (board KitCss087, frames 10 and 11). The style sheets stand in cascade layers
 * (public/layers.css), so between layers the order they load in decides nothing. Within a layer
 * it still does where two sheets tie; and an area that sets the look of a kit element goes
 * against the kit's ownership (frame 6). Both are listed in cascadeBaseline.json as they were when
 * the layers came: that list may only shrink, so no new tie and no new restyle comes in.
 * `npm run cascade:baseline` lowers it after a fix.
 */

const SRC = resolve(import.meta.dirname, "..");

/**
 * The sheets a module imports that are not ours (no `./` or `../`), in source order: static
 * imports, re-exports and dynamic `import()`.
 */
function foreignSheets(source: string): string[] {
  const statics = [
    ...source.matchAll(/^(?:import|export)\s+(?:[^"';]*?\sfrom\s+)?["']([^"']+\.css)["'];?/gm),
  ];
  const dynamics = [...source.matchAll(/\bimport\(\s*["']([^"']+\.css)["']\s*\)/g)];
  return [...statics, ...dynamics]
    .sort((x, y) => (x.index ?? 0) - (y.index ?? 0))
    .map(([, spec]) => spec ?? "")
    .filter((spec) => !spec.startsWith("./") && !spec.startsWith("../"));
}

const describeTie = ({ layer, a, b }: Tie) =>
  `@layer ${layer}: ${a.file}:${a.line} ${a.selector} { ${a.property} } and ${b.file}:${b.line} ${b.selector} { ${b.property} }`;
const describeRestyle = (found: Located) =>
  `${found.file}:${found.line} ${found.selector} { ${found.property}: ${found.value} }`;

/** A small source tree for the checker's own tests. */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "kalzit-cascade-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const fixtures: string[] = [];
afterAll(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
});

describe("the cascade layers", () => {
  it("puts every rule into a declared layer, without !important", () => {
    expect(layerProblems(SRC)).toEqual([]);
  });

  it("puts every sheet into the layer of its place: kit, shell, areas, appearance", () => {
    const misplaced = readSheets(SRC).flatMap(({ file, rules }) =>
      file === "styles/index.css"
        ? []
        : rules
            .filter((rule) => !layersOfSheet(file).includes(layerOf(rule) ?? ""))
            .map((rule) => `${file}:${rule.line} ${rule.selector} in ${layerOf(rule)}`),
    );
    expect(misplaced).toEqual([]);
    expect(layersOfSheet("components/button.css")).toEqual(["kit.parts"]);
    expect(layersOfSheet("components/dialog.css")).toEqual(["kit.composed"]);
    expect(layersOfSheet("shell/shellUx.css")).toEqual(["shell"]);
    expect(layersOfSheet("features/admin/admin.css")).toEqual(["features"]);
    expect(layersOfSheet("appearance/appearance.css")).toEqual(["overrides"]);
    expect(layersOfSheet("styles/utilities.css")).toEqual(["utilities"]);
  });

  it("loads only its own sheets from code, so third-party CSS comes through the layer vendor", () => {
    // A package's sheet imported from code would stand outside every layer and above all of
    // them; it goes through a sheet of ours with `@import ... layer(vendor)` (uplot.css). Tests
    // are left out: they never reach the page, and this file holds examples of what is refused.
    const outside = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .flatMap((path) =>
        foreignSheets(readFileSync(join(SRC, path), "utf8")).map((spec) => `${path}: ${spec}`),
      );
    expect(outside).toEqual([]);
    // The entry sheet brings only sheets of ours; the order of the layers is its own first line.
    const entry = readFileSync(join(SRC, "styles/index.css"), "utf8");
    const imports = [...entry.matchAll(/@import\s+"([^"]+)"/g)].map(([, spec]) => spec ?? "");
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((spec) => !/^\.\.?\/[\w/]+\.css$/.test(spec))).toEqual([]);
  });

  it("finds a package's sheet in static, re-exported and dynamic imports", () => {
    const source = [
      'import "./own.css";',
      'import "../components/kit.css";',
      'import "uplot/dist/uPlot.min.css";',
      'import styles from "pkg/a.css";',
      'export * from "pkg/b.css";',
      "const later = () => import('pkg/c.css');",
      'await import(\n  "pkg/d.css"\n);',
      'void import("./lazy.css");',
      'const notCss = import("pkg/module");',
    ].join("\n");
    expect(foreignSheets(source)).toEqual([
      "uplot/dist/uPlot.min.css",
      "pkg/a.css",
      "pkg/b.css",
      "pkg/c.css",
      "pkg/d.css",
    ]);
  });

  it("knows where every kit component puts its className", () => {
    const missing = kitComponentsWithClassName(SRC).filter((name) => !(name in KIT_ROOTS));
    expect(missing, "Add the component's root classes to KIT_ROOTS in test/cssCascade.ts").toEqual(
      [],
    );
  });
});

describe("the cascade check itself", () => {
  it("counts specificity as the browser does", () => {
    expect(specificity(".button")).toEqual([0, 1, 0]);
    expect(specificity(".a .b > span")).toEqual([0, 2, 1]);
    expect(specificity('.button--ghost:hover:not(:disabled, [aria-disabled="true"])')).toEqual([
      0, 3, 0,
    ]);
    expect(specificity(":where(.a, .b) .c")).toEqual([0, 1, 0]);
    expect(specificity(".a:is(#b, .c)::before")).toEqual([1, 1, 1]);
  });

  it("reads the subject: the last compound's classes, element and state", () => {
    expect(subjectOf(".toolbar .button:hover")).toEqual({
      tag: null,
      classes: ["button"],
      state: ":hover",
      states: [":hover"],
    });
    expect(subjectOf('.tab[aria-selected="true"]:hover').states).toEqual([
      ":hover",
      '[aria-selected="true"]',
    ]);
    expect(subjectOf("a.menu__item[aria-current]").tag).toBe("a");
  });

  it("knows which longhands a shorthand sets", () => {
    expect(longhands("border")).toContain("border-top-color");
    expect(longhands("border-color")).toContain("border-left-color");
    expect(longhands("border-inline-start")).toEqual([
      "border-left-width",
      "border-left-style",
      "border-left-color",
    ]);
    expect(longhands("padding-inline")).toEqual(["padding-left", "padding-right"]);
    expect(longhands("inset")).toEqual(["top", "right", "bottom", "left"]);
    expect(longhands("inline-size")).toEqual(["width"]);
  });

  it("finds a tie between two sheets on one element, as the frame on New was", () => {
    const root = fixture({
      "components/button.css":
        "@layer shell {\n  .button {\n    border: 1px solid transparent;\n  }\n}\n",
      "shell/top.css": "@layer shell {\n  .top-bar__new {\n    border-color: red;\n  }\n}\n",
      "shell/TopBar.tsx":
        '<ToolbarMenu label="New" icon="plus" text={<Icon name="chevronDown" />} className="top-bar__new" />',
      "components/other.css": "@layer shell {\n  .button {\n    color: red;\n  }\n}\n",
      "shell/far.css": "@layer shell {\n  .far {\n    color: blue;\n  }\n}\n",
    });
    fixtures.push(root);
    const ties = findTies(root);
    expect(ties.map(describeTie)).toEqual([
      "@layer shell: components/button.css:2 .button { border } and shell/top.css:2 .top-bar__new { border-color }",
    ]);
  });

  it("leaves rules alone that cannot meet: other layers, specificity, states or elements", () => {
    const root = fixture({
      "a/one.css":
        "@layer features {\n  .x { color: red; }\n  .y:hover { color: red; }\n  .p .q { color: red; }\n}\n",
      "b/two.css":
        "@layer shell {\n  .x { color: blue; }\n}\n@layer features {\n  .y { color: blue; }\n  .q { color: blue; }\n  .z { color: blue; }\n}\n",
    });
    fixtures.push(root);
    expect(findTies(root)).toEqual([]);
  });

  it("meets a rule in a state or a condition the other holds, not on another pseudo-element", () => {
    const root = fixture({
      "a/one.css": [
        "@layer features {",
        "  .p .y { color: red; }",
        "  @media (min-width: 1px) {",
        "    .p .q { color: red; }",
        "  }",
        "  .p .z::before { color: red; }",
        "}",
        "",
      ].join("\n"),
      "b/two.css": [
        "@layer features {",
        "  .y:hover { color: blue; }",
        "  .r .q { color: blue; }",
        "  .z:hover::after { color: blue; }",
        "}",
        "",
      ].join("\n"),
    });
    fixtures.push(root);
    expect(findTies(root).map(tieKey).sort()).toEqual(
      [
        "features | a/one.css .p .y { color } | b/two.css .y:hover { color }",
        "features | a/one.css @media (min-width: 1px) .p .q { color } | b/two.css .r .q { color }",
      ].sort(),
    );
  });

  it("finds an area that sets the look of a kit element, and lets it place one", () => {
    const root = fixture({
      "components/button.css": "@layer kit.parts {\n  .button { color: red; }\n}\n",
      "features/a/a.css":
        "@layer features {\n  .a__save { margin-inline-start: auto; color: blue; }\n  .a__save:hover { background: revert-layer; }\n}\n",
      "features/a/A.tsx": '<Button variant="primary" className="a__save">Save</Button>',
    });
    fixtures.push(root);
    expect(findRestyles(root).map(describeRestyle)).toEqual([
      "features/a/a.css:2 .a__save { color: blue }",
    ]);
  });
});

/** The commit CI compares the baseline with (as kit.test.ts): a fetch during a run cannot move it. */
const BASE = process.env.KALZIT_KIT_BASE || "origin/main";

interface Baseline {
  ties: string[];
  restyles: string[];
}

function mainBaseline(): Baseline | null {
  try {
    const text = execFileSync("git", ["show", `${BASE}:ui/src/styles/cascadeBaseline.json`], {
      cwd: SRC,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(text) as Baseline;
  } catch {
    // main without the baseline yet (or no git here): nothing to compare with.
    return null;
  }
}

describe("ties and restyles do not grow", () => {
  const recorded: Baseline = baseline;
  const ties = findTies(SRC);
  const restyles = findRestyles(SRC);

  it("brings no new tie between two sheets of one layer", () => {
    const known = new Set(recorded.ties);
    expect(
      ties.filter((tie) => !known.has(tieKey(tie))).map(describeTie),
      "Give the look to one sheet (a variant in the kit, or drop the losing line)",
    ).toEqual([]);
  });

  it("brings no new restyle of a kit element by an area", () => {
    const known = new Set(recorded.restyles);
    expect(
      restyles.filter((found) => !known.has(restyleKey(found))).map(describeRestyle),
      "Areas place kit elements (margin, grid, flex, width); the look comes from the kit's props",
    ).toEqual([]);
  });

  it("keeps the baseline tight, so a fixed tie or restyle cannot come back", () => {
    const tieKeys = new Set(ties.map(tieKey));
    const restyleKeys = new Set(restyles.map(restyleKey));
    expect(
      [
        ...recorded.ties.filter((key) => !tieKeys.has(key)),
        ...recorded.restyles.filter((key) => !restyleKeys.has(key)),
      ],
      "Run `npm run cascade:baseline` to drop these from the baseline",
    ).toEqual([]);
  });

  it("only shrinks against main's baseline", (context) => {
    const main = mainBaseline();
    if (main === null) {
      context.skip(`Not checked: ${BASE} has no cascade baseline yet.`);
      return;
    }
    const mainTies = new Set(main.ties);
    const mainRestyles = new Set(main.restyles);
    expect([
      ...recorded.ties.filter((key) => !mainTies.has(key)),
      ...recorded.restyles.filter((key) => !mainRestyles.has(key)),
    ]).toEqual([]);
  });

  it("reads the baseline the script writes", () => {
    const file = JSON.parse(
      readFileSync(resolve(SRC, "styles/cascadeBaseline.json"), "utf8"),
    ) as Baseline;
    expect(file.ties).toEqual([...file.ties].sort());
    expect(file.restyles).toEqual([...file.restyles].sort());
  });
});
