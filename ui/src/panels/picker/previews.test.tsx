import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PANELS } from "../registry";
import { GenericPreview, PREVIEW_INSET, PREVIEW_VIEWBOX } from "./previews";

afterEach(cleanup);

const WIDTH = 64;
const HEIGHT = 40;

/** The drawings of every built-in panel, and the one for panels without their own. */
const drawings = [
  ...PANELS.flatMap((panel) =>
    panel.Preview === undefined ? [] : [{ type: panel.type, Preview: panel.Preview }],
  ),
  { type: "generic", Preview: GenericPreview },
];

const num = (element: Element, name: string) => Number(element.getAttribute(name) ?? "0");

/** Where a shape lies on the drawing grid, before the inset; arcs by their end points. */
function bounds(shape: Element): [number, number, number, number] | null {
  switch (shape.tagName.toLowerCase()) {
    case "rect": {
      const x = num(shape, "x");
      const y = num(shape, "y");
      return [x, y, x + num(shape, "width"), y + num(shape, "height")];
    }
    case "circle": {
      const r = num(shape, "r");
      const cx = num(shape, "cx");
      const cy = num(shape, "cy");
      return [cx - r, cy - r, cx + r, cy + r];
    }
    case "line":
      return [
        Math.min(num(shape, "x1"), num(shape, "x2")),
        Math.min(num(shape, "y1"), num(shape, "y2")),
        Math.max(num(shape, "x1"), num(shape, "x2")),
        Math.max(num(shape, "y1"), num(shape, "y2")),
      ];
    case "path": {
      // Absolute M, L, H, V and A commands, as the drawings use.
      const xs: number[] = [];
      const ys: number[] = [];
      const d = shape.getAttribute("d") ?? "";
      for (const [, command, args] of d.matchAll(/([MLHVAZ])([^MLHVAZ]*)/g)) {
        const values = (args ?? "")
          .trim()
          .split(/[\s,]+/)
          .filter(Boolean)
          .map(Number);
        if (command === "H") xs.push(...values);
        else if (command === "V") ys.push(...values);
        else if (command === "A") {
          // rx ry rotation large-arc sweep x y: the end point counts.
          xs.push(values[5] ?? 0);
          ys.push(values[6] ?? 0);
        } else {
          for (let i = 0; i + 1 < values.length; i += 2) {
            xs.push(values[i] ?? 0);
            ys.push(values[i + 1] ?? 0);
          }
        }
      }
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
    default:
      return null;
  }
}

describe("the panel picker's drawings", () => {
  it.each(drawings)("$type: one grid, one inset, inside the box", ({ Preview }) => {
    const { container } = render(<Preview />);
    const svg = container.querySelector("svg");
    expect(svg?.classList.contains("preview")).toBe(true);
    expect(svg?.getAttribute("viewBox")).toBe(PREVIEW_VIEWBOX);
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    // Everything is drawn through the same inset, so every drawing keeps the same margin.
    expect(svg?.children).toHaveLength(1);
    const art = svg?.firstElementChild;
    expect(art?.getAttribute("class")).toBe("preview__art");
    expect(art?.getAttribute("transform")).toBe(PREVIEW_INSET);
    const shapes = [...(art?.querySelectorAll("rect, circle, line, path") ?? [])];
    expect(shapes.length).toBeGreaterThan(0);
    for (const shape of shapes) {
      const box = bounds(shape);
      if (box === null) continue;
      const [x1, y1, x2, y2] = box;
      const where = shape.outerHTML;
      expect(x1, where).toBeGreaterThanOrEqual(0);
      expect(y1, where).toBeGreaterThanOrEqual(0);
      expect(x2, where).toBeLessThanOrEqual(WIDTH);
      expect(y2, where).toBeLessThanOrEqual(HEIGHT);
    }
  });

  it.each(drawings)("$type: only the one calm scale and neutral fills", ({ Preview }) => {
    const { container } = render(<Preview />);
    for (const element of container.querySelectorAll("svg *")) {
      const where = element.outerHTML;
      expect(element.getAttribute("class") ?? "", where).not.toMatch(/\b(series-\d|tone--)/);
      expect(element.getAttribute("fill"), where).toBeNull();
      expect(element.getAttribute("stroke"), where).toBeNull();
    }
  });
});
