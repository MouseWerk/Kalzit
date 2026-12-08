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

/** Stroke widths of the stroked classes (viz.css), so a stroke's outer half counts too. */
const STROKE: Readonly<Record<string, number>> = {
  preview__line: 2,
  preview__track: 6,
  preview__stroke: 6,
  preview__edge: 1.5,
};

function strokeWidth(shape: Element): number {
  const classes = (shape.getAttribute("class") ?? "").split(/\s+/);
  return Math.max(0, ...classes.map((name) => STROKE[name] ?? 0));
}

/**
 * Points along a circular arc (rx = ry, no rotation) from (x0, y0) to (x1, y1), so its bulge
 * counts, not only its end points (SVG 1.1, F.6.5, center parameterization).
 */
function arcPoints(
  x0: number,
  y0: number,
  [rx, , , large, sweep, x1, y1]: number[],
): [number, number][] {
  const r = rx ?? 0;
  const ex = x1 ?? 0;
  const ey = y1 ?? 0;
  const mx = (x0 - ex) / 2;
  const my = (y0 - ey) / 2;
  const half = Math.hypot(mx, my);
  const radius = Math.max(r, half);
  const sign = large === sweep ? -1 : 1;
  const k = (sign * Math.sqrt(Math.max(0, radius * radius - half * half))) / (half || 1);
  const cx = (x0 + ex) / 2 + k * my;
  const cy = (y0 + ey) / 2 - k * mx;
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  let delta = Math.atan2(ey - cy, ex - cx) - a0;
  if (sweep === 1 && delta < 0) delta += 2 * Math.PI;
  if (sweep === 0 && delta > 0) delta -= 2 * Math.PI;
  const points: [number, number][] = [];
  for (let i = 0; i <= 64; i += 1) {
    const angle = a0 + (delta * i) / 64;
    points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
  }
  return points;
}

/** Where a shape lies on the drawing grid, before the inset, its stroke included. */
function bounds(shape: Element): [number, number, number, number] | null {
  const pad = strokeWidth(shape) / 2;
  const grow = ([x1, y1, x2, y2]: number[]): [number, number, number, number] => [
    (x1 ?? 0) - pad,
    (y1 ?? 0) - pad,
    (x2 ?? 0) + pad,
    (y2 ?? 0) + pad,
  ];
  switch (shape.tagName.toLowerCase()) {
    case "rect": {
      const x = num(shape, "x");
      const y = num(shape, "y");
      return grow([x, y, x + num(shape, "width"), y + num(shape, "height")]);
    }
    case "circle": {
      const r = num(shape, "r");
      const cx = num(shape, "cx");
      const cy = num(shape, "cy");
      return grow([cx - r, cy - r, cx + r, cy + r]);
    }
    case "line":
      return grow([
        Math.min(num(shape, "x1"), num(shape, "x2")),
        Math.min(num(shape, "y1"), num(shape, "y2")),
        Math.max(num(shape, "x1"), num(shape, "x2")),
        Math.max(num(shape, "y1"), num(shape, "y2")),
      ]);
    case "path": {
      // Absolute M, L, H, V and A commands, as the drawings use.
      const xs: number[] = [];
      const ys: number[] = [];
      let x = 0;
      let y = 0;
      const d = shape.getAttribute("d") ?? "";
      for (const [, command, args] of d.matchAll(/([MLHVAZ])([^MLHVAZ]*)/g)) {
        const values = (args ?? "")
          .trim()
          .split(/[\s,]+/)
          .filter(Boolean)
          .map(Number);
        if (command === "H") {
          for (const value of values) x = value;
        } else if (command === "V") {
          for (const value of values) y = value;
        } else if (command === "A") {
          for (const [px, py] of arcPoints(x, y, values)) {
            xs.push(px);
            ys.push(py);
          }
          x = values[5] ?? 0;
          y = values[6] ?? 0;
        } else {
          for (let i = 0; i + 1 < values.length; i += 2) {
            x = values[i] ?? 0;
            y = values[i + 1] ?? 0;
            xs.push(x);
            ys.push(y);
          }
          continue;
        }
        xs.push(x);
        ys.push(y);
      }
      return grow([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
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
