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
});
