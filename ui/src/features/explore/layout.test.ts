import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PANELS } from "../../panels/registry";
import { parseCss } from "../../test/cssParse";

/**
 * jsdom applies no stylesheets, so this checks the wiring instead: the layout that gives a panel
 * body its height must come with PanelBody itself, in the panels' own stylesheet. Explore once
 * rendered PanelBody before any dashboard page had loaded dashboards.css; a chart there had no
 * height at all.
 */
const SRC = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(SRC, path), "utf8");

function declarations(path: string, selector: string) {
  return parseCss(read(path)).find((rule) => rule.selector === selector)?.declarations ?? [];
}

describe("panel body layout outside dashboards", () => {
  it("is in the stylesheet PanelBody imports, not in the dashboard stylesheet", () => {
    expect(read("features/dashboards/PanelCard.tsx")).toContain(
      'import "../../panels/panels.css";',
    );
    expect(declarations("panels/panels.css", ".panel-content")).toContainEqual({
      property: "height",
      value: "100%",
    });
    expect(declarations("panels/panels.css", ".panel-content__viz")).toContainEqual({
      property: "flex",
      value: "1",
    });
    expect(declarations("features/dashboards/dashboards.css", ".panel-content__viz")).toEqual([]);
  });

  it("gives Explore's result a height for the chart to fill", () => {
    // The box takes the rest of the result's column (a flex basis of 0 is a definite height for
    // the chart inside), never less than the result's least height.
    const panel = declarations("features/explore/explore.css", ".explore__panel");
    expect(panel).toContainEqual({ property: "flex", value: "1 1 0" });
    expect(panel).toContainEqual({ property: "min-height", value: "var(--size-result)" });
    expect(declarations("features/explore/explore.css", ".explore__result")).toContainEqual({
      property: "flex-direction",
      value: "column",
    });
  });

  it("sizes the results that list their content by that content, and drawings by the room", () => {
    // Content-sized panels end their box after the content (no empty frame below a short table);
    // the others draw into the room and fill it.
    const content = PANELS.filter((panel) => panel.sizing === "content").map((p) => p.type);
    expect(content.sort()).toEqual([
      "document",
      "documents",
      "path",
      "schema",
      "table",
      "text",
      "trace",
    ]);
    expect(read("features/dashboards/PanelCard.tsx")).toContain(
      'className="panel-content" data-sizing={plugin.sizing}',
    );
    const css = read("features/explore/explore.css");
    expect(css).toContain('.panel-content[data-sizing="content"]');
    expect(css).toContain("contain: size;");
    // The tab panels sit in a box of their own, beside the bar and the summary, on both pages.
    expect(read("features/explore/ExplorePage.tsx")).toContain('className="explore__panels"');
    expect(read("features/analyses/AnalysisViewPage.tsx")).toContain('className="explore__panels"');
    // The cap and the containment hold on a desktop only; on a phone the page scrolls.
    const desktop = css.slice(
      css.indexOf("@media screen and (width > 48rem) {", css.indexOf(".explore__panel {")),
    );
    expect(desktop).toContain("contain: size;");
    // On the tab panels' box, not on the whole result (its bar and summary keep their height).
    const box = desktop.indexOf(".explore__panels:has(");
    expect(box).toBeGreaterThanOrEqual(0);
    expect(box).toBeLessThan(desktop.indexOf("contain: size;"));
    expect(desktop.slice(0, desktop.indexOf("contain: size;"))).not.toContain(
      ".explore__result:has(",
    );
    expect(
      css.slice(
        0,
        css.indexOf("@media screen and (width > 48rem) {", css.indexOf(".explore__panel {")),
      ),
    ).not.toContain("contain: size;");
  });

  it("lets a trace with a span open take the trace's least room on a desktop", () => {
    // In a narrow body the span's details lie over the waterfall; a short waterfall alone would
    // cut them off.
    const css = read("features/explore/explore.css");
    const rule = css.indexOf(
      '.explore__panel:has(> .panel-content[data-sizing="content"] .span-detail)',
    );
    expect(rule).toBeGreaterThanOrEqual(0);
    // Inside the desktop block: the block opened before the rule closes after it.
    const desktop = css.lastIndexOf("@media screen and (width > 48rem) {", rule);
    expect(desktop).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let end = -1;
    for (let i = css.indexOf("{", desktop); i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      if (css[i] === "}") depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
    expect(end).toBeGreaterThan(rule);
    // The same room a trace keeps, from the tokens.
    expect(
      declarations(
        "features/explore/explore.css",
        '.explore__panel:has(> .panel-content[data-sizing="content"] .span-detail)',
      ),
    ).toEqual([
      {
        property: "min-height",
        value: "min(var(--size-trace-result), calc(100dvh - var(--space-16)))",
      },
    ]);
    expect(read("styles/tokens.css")).toContain("--size-trace-result: 42rem;");
  });

  it("sizes the graph schema and the query plan tabs by the same rule", () => {
    // The plan's tree and the schema as a list are content-sized; the schema drawn as a graph,
    // like a graph result, fills the room.
    const css = read("features/explore/explore.css");
    const content =
      ':is(.text-panel,.logs,.inspect,.explore__project,.pattern-plan,.pattern-schema[data-sizing="content"])';
    const flat = css.replace(/\s+/g, "");
    // The box, the phone's cap, the desktop's containment and the desktop's shrink: all four.
    expect(flat.split(content).length - 1).toBe(4);
    const schema = read("features/graphPatterns/GraphSchemaView.tsx");
    expect(schema).toContain('data-sizing={view === "list" ? "content" : undefined}');
    // Loading, failure and an empty schema are messages, content-sized too.
    expect(schema.match(/className="pattern-schema" data-sizing="content"/g)?.length).toBe(3);
    expect(read("features/graphPatterns/PlanView.tsx")).toContain('className="pattern-plan"');
    expect(read("features/explore/ExplorePage.tsx")).toContain('name === "graphSchema"');
    // The drawing takes the room on a desktop only; on a phone it keeps its own height.
    const desktop = css.slice(css.indexOf("Desktop: the graph schema drawn as a graph fills"));
    expect(desktop.indexOf("@media screen and (width > 48rem) {")).toBeLessThan(
      desktop.indexOf('.pattern-schema:not([data-sizing="content"]) .pattern-schema__drawing'),
    );
    expect(
      declarations(
        "features/explore/explore.css",
        '.explore__panel > .pattern-schema:not([data-sizing="content"]) .pattern-schema__drawing',
      ),
    ).toEqual([
      { property: "height", value: "100%" },
      { property: "max-height", value: "none" },
    ]);
  });
});
