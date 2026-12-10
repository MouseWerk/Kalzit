import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  FACET,
  hasSmallDrawing,
  ICON_NAMES,
  Icon,
  type IconName,
  iconFacet,
  iconFills,
  iconMotion,
  iconOrigin,
  iconPath,
  iconSmallPath,
  isIconName,
  subpaths,
} from "./Icon";

/**
 * Keeps the icon set in one style (grid, size, centering, no duplicates) and its use accessible
 * (decorative icons hidden, icon-only buttons named).
 */

type Point = [number, number];

/** Points along an SVG path, curves and arcs sampled, for its bounding box. */
function samplePath(d: string): Point[] {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? [];
  const points: Point[] = [];
  let i = 0;
  let command = "";
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const num = () => Number(tokens[i++]);
  const curve = (pts: Point[]) => {
    for (let t = 0; t <= 1; t += 1 / 16) {
      // De Casteljau over the control points.
      let layer = pts;
      while (layer.length > 1) {
        layer = layer.slice(1).map((p, k) => {
          const q = layer[k] as Point;
          return [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t] as Point;
        });
      }
      points.push(layer[0] as Point);
    }
  };
  const arc = (
    rx: number,
    ry: number,
    rot: number,
    large: number,
    sweep: number,
    ex: number,
    ey: number,
  ) => {
    // Endpoint to center parameterization (SVG 1.1, F.6.5), rotation 0 in every icon.
    expect(rot).toBe(0);
    const dx = (x - ex) / 2;
    const dy = (y - ey) / 2;
    const lambda = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
    if (lambda > 1) {
      rx *= Math.sqrt(lambda);
      ry *= Math.sqrt(lambda);
    }
    const sign = large === sweep ? -1 : 1;
    const num2 = rx * rx * ry * ry - rx * rx * dy * dy - ry * ry * dx * dx;
    const coef = sign * Math.sqrt(Math.max(0, num2 / (rx * rx * dy * dy + ry * ry * dx * dx)));
    const cx = coef * ((rx * dy) / ry) + (x + ex) / 2;
    const cy = coef * (-(ry * dx) / rx) + (y + ey) / 2;
    const a1 = Math.atan2((y - cy) / ry, (x - cx) / rx);
    let delta = Math.atan2((ey - cy) / ry, (ex - cx) / rx) - a1;
    if (sweep && delta < 0) delta += 2 * Math.PI;
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    for (let k = 0; k <= 32; k++) {
      const a = a1 + (delta * k) / 32;
      points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  };
  let lastControl: Point | null = null;
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i] ?? "")) {
      command = tokens[i++] ?? "";
    }
    const rel = command === command.toLowerCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    let control: Point | null = null;
    switch (command.toLowerCase()) {
      case "m":
        x = num() + ox;
        y = num() + oy;
        startX = x;
        startY = y;
        points.push([x, y]);
        command = rel ? "l" : "L";
        break;
      case "l":
        x = num() + ox;
        y = num() + oy;
        points.push([x, y]);
        break;
      case "h":
        x = num() + ox;
        points.push([x, y]);
        break;
      case "v":
        y = num() + oy;
        points.push([x, y]);
        break;
      case "c": {
        const c1: Point = [num() + ox, num() + oy];
        const c2: Point = [num() + ox, num() + oy];
        const end: Point = [num() + ox, num() + oy];
        curve([[x, y], c1, c2, end]);
        control = c2;
        [x, y] = end;
        break;
      }
      case "s": {
        const c1: Point =
          lastControl === null ? [x, y] : [2 * x - lastControl[0], 2 * y - lastControl[1]];
        const c2: Point = [num() + ox, num() + oy];
        const end: Point = [num() + ox, num() + oy];
        curve([[x, y], c1, c2, end]);
        control = c2;
        [x, y] = end;
        break;
      }
      case "a": {
        const rx = num();
        const ry = num();
        const rot = num();
        const large = num();
        const sweep = num();
        const ex = num() + ox;
        const ey = num() + oy;
        arc(rx, ry, rot, large, sweep, ex, ey);
        x = ex;
        y = ey;
        break;
      }
      case "z":
        x = startX;
        y = startY;
        break;
      default:
        throw new Error(`path command ${command} is not supported by the icon test`);
    }
    lastControl = control;
  }
  return points;
}

function box(d: string) {
  const points = samplePath(d);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x0, x1, y0, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

describe("the icon set", () => {
  it("keeps every drawing inside the live area of the 24 px grid", () => {
    const outside = ICON_NAMES.filter((name) => {
      const b = box(iconPath(name));
      return b.x0 < 2.9 || b.y0 < 1.9 || b.x1 > 21.1 || b.y1 > 22.1;
    });
    // Only the brand mark reaches past 3..21 vertically: it is drawn as on the website.
    expect(outside).toEqual([]);
    const tall = ICON_NAMES.filter((name) => {
      const b = box(iconPath(name));
      return name !== "logo" && (b.y0 < 2.9 || b.y1 > 21.1);
    });
    expect(tall).toEqual([]);
  });

  it("centers every drawing on the grid, so icons line up next to each other and to text", () => {
    // A drawing on pixel centres (the plus) sits exactly on its own origin, which is at most half
    // a pixel off the grid's centre at 16 px (0.75 units).
    const offCenter = ICON_NAMES.flatMap((name) => {
      const b = box(iconPath(name));
      const origin = iconOrigin(name);
      const near = origin === 12 ? 0.6 : 0.01;
      return Math.abs(origin - 12) > 0.75 ||
        Math.abs(b.cx - origin) > near ||
        Math.abs(b.cy - origin) > near
        ? [`${name} ${b.cx.toFixed(2)},${b.cy.toFixed(2)}`]
        : [];
    });
    expect(offCenter).toEqual([]);
  });

  it("draws the plus on pixel centres at 16 and 12 px, so its shafts stay crisp", () => {
    // 1.5 units are 1 px at 16 px and 2 units 1 px at 12 px: a shaft is crisp when its middle
    // falls on a pixel's middle (x.5 px); on 2x screens the 2 px shaft covers whole pixels.
    for (const [size, small] of [
      [16, false],
      [12, true],
    ] as const) {
      const origin = iconOrigin("plus", small);
      expect(((origin * size) / 24) % 1).toBeCloseTo(0.5, 6);
      expect(((origin * size * 2) / 24) % 1).toBeCloseTo(0, 6);
    }
  });

  it("turns each quarter-turn icon about its own centre, so it does not jump as it turns", () => {
    // The motion rotates about the icon's origin (components.css: 12,12, or the plus's pixel
    // origin); every stroke of a cross must be centred there, or the cross is lopsided at rest
    // and shifts while it turns (the plus once had shafts at 11.25 on arms from 5 to 19).
    const quarter = ICON_NAMES.filter((name) => iconMotion(name)?.motion === "quarter");
    expect(quarter).toContain("plus");
    const lopsided = quarter.flatMap((name) =>
      [false, true].flatMap((small) => {
        const d = small ? iconSmallPath(name) : iconPath(name);
        const origin = iconOrigin(name, small);
        return d === undefined
          ? []
          : subpaths(d).flatMap((part) => {
              const b = box(part);
              const off = Math.abs(b.cx - origin) > 0.01 || Math.abs(b.cy - origin) > 0.01;
              return off ? [`${name} ${part}`] : [];
            });
      }),
    );
    expect(lopsided).toEqual([]);
  });

  it("turns a drawing on pixel centres about that point (components.css)", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../styles/components.css"), "utf8");
    const rule = (selector: string, origin: number) =>
      `${selector} :is(.icon__body, .icon__part) {\n    transform-origin: ${origin}px ${origin}px;`;
    expect(css).toContain(rule('.icon[data-origin="pixel"]', iconOrigin("plus")));
    expect(css).toContain(rule('.icon--small[data-origin="pixel"]', iconOrigin("plus", true)));
    const { container } = render(<Icon name="plus" />);
    expect(container.querySelector("svg")?.getAttribute("data-origin")).toBe("pixel");
  });

  it('draws 24 px (size="xl") with the 16 px drawing, sized by the kit (components.css)', () => {
    const css = readFileSync(resolve(import.meta.dirname, "../styles/components.css"), "utf8");
    expect(css).toContain(
      ".icon--xl {\n    width: var(--icon-size-xl);\n    height: var(--icon-size-xl);\n  }",
    );
    const drawing = (container: HTMLElement) =>
      [...container.querySelectorAll("path")].map((path) => path.getAttribute("d"));
    const regular = render(<Icon name="dataSources" />).container;
    const xl = render(<Icon name="dataSources" size="xl" />).container;
    expect(xl.querySelector("svg")?.getAttribute("class")).toBe("icon icon--xl");
    expect(regular.querySelector("svg")?.getAttribute("class")).toBe("icon");
    expect(drawing(xl)).toEqual(drawing(regular));
    expect(drawing(xl).length).toBeGreaterThan(0);
  });

  it("draws each picture once (the filled star is the outlined one, filled)", () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    for (const name of ICON_NAMES) {
      const d = iconPath(name);
      const other = seen.get(d);
      if (other !== undefined && !(other === "star" && name === "starFilled")) {
        duplicates.push(`${other} = ${name}`);
      }
      seen.set(d, name);
    }
    expect(duplicates).toEqual([]);
  });

  it("keeps every lit facet and filled part inside its icon, every 12 px drawing on the grid", () => {
    const stray = ICON_NAMES.flatMap((name) => {
      const facet = iconFacet(name);
      if (facet === undefined) return [];
      const outer = box(iconPath(name));
      const b = box(facet);
      const inside =
        b.x0 >= outer.x0 - 0.01 &&
        b.x1 <= outer.x1 + 0.01 &&
        b.y0 >= outer.y0 - 0.01 &&
        b.y1 <= outer.y1 + 0.01;
      return inside ? [] : [name];
    });
    expect(stray).toEqual([]);
    const strayFills = ICON_NAMES.flatMap((name) =>
      iconFills(name).flatMap((fill) => {
        const b = box(fill);
        return b.x0 >= 2.9 && b.y0 >= 2.9 && b.x1 <= 21.1 && b.y1 <= 21.1 ? [] : [name];
      }),
    );
    expect(strayFills).toEqual([]);
    const offGrid = ICON_NAMES.flatMap((name) => {
      const small = iconSmallPath(name);
      if (small === undefined) return [];
      const b = box(small);
      // A drawing on pixel centres sits exactly on its origin, at most half a pixel (1 unit at
      // 12 px) off the grid's centre.
      const origin = iconOrigin(name, true);
      const near = origin === 12 ? 0.6 : 0.01;
      const ok =
        b.x0 >= 2.9 &&
        b.y0 >= 2.9 &&
        b.x1 <= 21.1 &&
        b.y1 <= 21.1 &&
        Math.abs(origin - 12) <= 1 &&
        Math.abs(b.cx - origin) <= near &&
        Math.abs(b.cy - origin) <= near;
      return ok ? [] : [name];
    });
    expect(offGrid).toEqual([]);
  });

  it("keeps the facets for icons with a surface; controls stay pure line", () => {
    const controls: IconName[] = ["plus", "minus", "close", "check", "chevron", "back", "more"];
    expect(controls.filter((name) => iconFacet(name) !== undefined)).toEqual([]);
  });

  it("draws every icon as reviewed on board Icons.dc.html (outline, facet and 12 px drawing)", () => {
    const drawings = Object.fromEntries(
      ICON_NAMES.map((name) => [
        name,
        {
          path: iconPath(name),
          facet: iconFacet(name) ?? null,
          fills: iconFills(name),
          small: iconSmallPath(name) ?? null,
        },
      ]),
    );
    expect(drawings).toMatchSnapshot();
  });

  it("renders one style: current color, round caps, mitered joins, hidden from screen readers", () => {
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg?.getAttribute("stroke")).toBe("currentColor");
      expect(svg?.getAttribute("stroke-linecap")).toBe("round");
      expect(svg?.getAttribute("stroke-linejoin")).toBe("miter");
      // Sharp angles (star points, arrow tips) turn into bevels instead of spikes.
      expect(svg?.getAttribute("stroke-miterlimit")).toBe("2");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.getAttribute("focusable")).toBe("false");
      for (const path of container.querySelectorAll("path")) {
        expect(path.getAttribute("fill") ?? "none").toMatch(/^(none|currentColor)$/);
      }
      const facets = container.querySelectorAll(".icon__facet");
      expect(facets.length).toBe(iconFacet(name) === undefined ? 0 : 1);
      // The tint without the stylesheet; components.css sets it from --icon-facet-opacity.
      for (const facet of facets) expect(facet.getAttribute("fill-opacity")).toBe("0.2");
      unmount();
    }
  });
});

interface Polyline {
  points: Point[];
  closed: boolean;
}

/** The subpaths of an outline as their corner points; the set draws straight lines only. */
function polylines(d: string): Polyline[] {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? [];
  const lines: Polyline[] = [];
  let current: Polyline | undefined;
  let i = 0;
  let command = "";
  let x = 0;
  let y = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i] ?? "")) {
      command = tokens[i++] ?? "";
    }
    const rel = command === command.toLowerCase();
    switch (command.toLowerCase()) {
      case "m":
        x = num() + (rel ? x : 0);
        y = num() + (rel ? y : 0);
        current = { points: [[x, y]], closed: false };
        lines.push(current);
        command = rel ? "l" : "L";
        break;
      case "l":
        x = num() + (rel ? x : 0);
        y = num() + (rel ? y : 0);
        current?.points.push([x, y]);
        break;
      case "h":
        x = num() + (rel ? x : 0);
        current?.points.push([x, y]);
        break;
      case "v":
        y = num() + (rel ? y : 0);
        current?.points.push([x, y]);
        break;
      case "z":
        if (current !== undefined) {
          current.closed = true;
          [x, y] = current.points[0] as Point;
        }
        break;
      default:
        throw new Error(`path command ${command}: the icon set draws straight lines only`);
    }
  }
  return lines;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** The segments of an outline, the closing one included. */
function segments(d: string): [Point, Point][] {
  return polylines(d).flatMap(({ points, closed }) => {
    const first = points[0] as Point;
    const last = points.at(-1) as Point;
    const open = !near(first[0], last[0]) || !near(first[1], last[1]);
    const seq = closed && open ? [...points, first] : points;
    return seq.slice(1).map((p, k) => [seq[k] as Point, p] as [Point, Point]);
  });
}

const vertical = ([a, b]: [Point, Point]) => near(a[0], b[0]) && !near(a[1], b[1]);
const horizontal = ([a, b]: [Point, Point]) => near(a[1], b[1]) && !near(a[0], b[0]);

/** 0.75 + 1.5k: at 16 px (1.5 units to the pixel) the middle of a pixel. */
const onPixel = (v: number) => near((v - 0.75) / 1.5, Math.round((v - 0.75) / 1.5));

/** The brand mark keeps the drawing of the website, stroke for stroke. */
const BRAND: ReadonlySet<IconName> = new Set<IconName>(["logo"]);

/**
 * Closed shapes that keep a square corner, each with its reason (board KitCss087.dc.html,
 * D16: every other closed shape cuts its corners at 45 degrees).
 */
const SQUARE_CORNERS: Readonly<Partial<Record<IconName, string>>> = {
  dashboards: "the tiles of a dashboard's grid: the square is the picture",
  edit: "the point of the pencil",
};

/** The corners of closed shapes where a horizontal and a vertical stroke meet. */
function squareCorners(d: string): Point[] {
  return polylines(d).flatMap(({ points, closed }) => {
    if (!closed) return [];
    const last = points.at(-1) as Point;
    const first = points[0] as Point;
    const ring = near(last[0], first[0]) && near(last[1], first[1]) ? points.slice(0, -1) : points;
    return ring.flatMap((p, k) => {
      const prev = ring[(k - 1 + ring.length) % ring.length] as Point;
      const next = ring[(k + 1) % ring.length] as Point;
      const a: [Point, Point] = [prev, p];
      const b: [Point, Point] = [p, next];
      return (horizontal(a) && vertical(b)) || (vertical(a) && horizontal(b)) ? [p] : [];
    });
  });
}

/** The distance of a point from a segment. */
function distance(p: Point, [a, b]: [Point, Point]): number {
  const [vx, vy] = [b[0] - a[0], b[1] - a[1]];
  const length = vx * vx + vy * vy;
  const t =
    length === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / length));
  return Math.hypot(a[0] + t * vx - p[0], a[1] + t * vy - p[1]);
}

/**
 * The corners of open strokes that close a shape all the same: both ends rest on other strokes
 * of the icon (the body of `home` under its roof, the door on the ground line).
 */
function closingCorners(d: string): Point[] {
  const lines = polylines(d);
  return lines.flatMap(({ points, closed }, index) => {
    if (closed || points.length < 3) return [];
    const others = lines
      .filter((_, other) => other !== index)
      .flatMap((line) => segments(serialize(line)));
    const rests = (p: Point) => others.some((segment) => distance(p, segment) < 0.35);
    const first = points[0] as Point;
    const last = points.at(-1) as Point;
    const meet = near(first[0], last[0]) && near(first[1], last[1]);
    if (!meet && !(rests(first) && rests(last))) return [];
    return points.slice(1, -1).flatMap((p, k) => {
      const a: [Point, Point] = [points[k] as Point, p];
      const b: [Point, Point] = [p, points[k + 2] as Point];
      return (horizontal(a) && vertical(b)) || (vertical(a) && horizontal(b)) ? [p] : [];
    });
  });
}

/** One polyline as path data again. */
function serialize({ points, closed }: { points: Point[]; closed: boolean }): string {
  const [first, ...rest] = points;
  if (first === undefined) return "";
  return `M${first[0]} ${first[1]}${rest.map(([x, y]) => `L${x} ${y}`).join("")}${closed ? "z" : ""}`;
}

/**
 * Open strokes that keep a square corner where they meet the shape they close, each with its
 * reason: a crease or a slice is drawn by that corner.
 */
const SQUARE_CREASES: Readonly<Partial<Record<IconName, string>>> = {
  file: "the crease of the folded corner",
  fileTable: "the crease of the folded corner",
  report: "the crease of the folded corner",
  pie: "the point of the slice in the middle",
};

describe("the icon set on the pixel grid (board KitCss087.dc.html, frames 15, 16 and 19)", () => {
  it("draws straight lines only: no curves, no circles", () => {
    for (const name of ICON_NAMES) {
      const drawings = [
        iconPath(name),
        iconFacet(name) ?? "",
        ...iconFills(name),
        iconSmallPath(name) ?? "",
      ];
      for (const d of drawings) expect(() => polylines(d), name).not.toThrow();
    }
  });

  it("puts every horizontal and vertical stroke on the middle of a pixel at 16 px", () => {
    // At 16 px a unit is 2/3 px and the 1.5 unit stroke one pixel: a stroke on 0.75 + 1.5k
    // covers one pixel, on a whole number it smears over two half grey ones.
    expect((0.75 * 16) / 24).toBe(0.5);
    expect((1.5 * 16) / 24).toBe(1);
    // No exception for a mark on the middle (the bar of `alert`, the shaft of `minus`): such an
    // icon is drawn about a pixel's middle instead of 12 (PIXEL_ORIGINS, frame 19).
    const blurred = ICON_NAMES.filter((name) => !BRAND.has(name)).flatMap((name) =>
      segments(iconPath(name)).flatMap((segment) => {
        const at = vertical(segment) ? segment[0][0] : horizontal(segment) ? segment[0][1] : null;
        return at === null || onPixel(at) ? [] : [`${name} at ${at}`];
      }),
    );
    expect(blurred).toEqual([]);
    // Every origin other than the grid's centre is itself the middle of a pixel.
    const offOrigins = ICON_NAMES.filter((name) => {
      const origin = iconOrigin(name);
      return origin !== 12 && !onPixel(origin);
    });
    expect(offOrigins).toEqual([]);
  });

  it("cuts the corners of closed shapes at 45 degrees, except where a square is the picture", () => {
    const square = ICON_NAMES.flatMap((name) =>
      SQUARE_CORNERS[name] === undefined && squareCorners(iconPath(name)).length > 0 ? [name] : [],
    );
    expect(square).toEqual([]);
    // The list stays short: each entry still needs its square corner.
    const stale = Object.keys(SQUARE_CORNERS).filter(
      (name) => !isIconName(name) || squareCorners(iconPath(name)).length === 0,
    );
    expect(stale).toEqual([]);
  });

  it("cuts the corners of open strokes that close a shape too (the body of home)", () => {
    const square = ICON_NAMES.flatMap((name) =>
      BRAND.has(name) || SQUARE_CREASES[name] !== undefined
        ? []
        : closingCorners(iconPath(name)).map(([x, y]) => `${name} at ${x},${y}`),
    );
    expect(square).toEqual([]);
    expect(closingCorners("M5.25 9V20.25H18.75V9M3.5 10.5L12 3.5L20.5 10.5")).toHaveLength(2);
    const stale = Object.keys(SQUARE_CREASES).filter(
      (name) => !isIconName(name) || closingCorners(iconPath(name)).length === 0,
    );
    expect(stale).toEqual([]);
  });

  it("tells an error, a warning and a note apart (D15)", () => {
    // The error is the octagon with "!", the warning a triangle with "!", the note the octagon
    // with an "i" on a foot: never one drawing mirrored into another.
    const octagon = polylines(iconPath("alert"))[0];
    expect(polylines(iconPath("info"))[0]).toEqual(octagon);
    expect(polylines(iconPath("warning"))[0]?.points).toHaveLength(3);
    const marks = (name: IconName) => subpaths(iconPath(name)).slice(1).join("");
    expect(new Set([marks("alert"), marks("info"), marks("warning")]).size).toBe(3);
    // The "i" has a serif and a foot, so it reads as an "i" and not as an "!" upside down.
    expect(polylines(marks("info")).some(({ points }) => points.length >= 3)).toBe(true);
  });

  it("has a 12 px drawing only for arrows, chevrons, plus, minus and close", () => {
    expect(ICON_NAMES.filter((name) => hasSmallDrawing(name)).sort()).toEqual(
      [
        "arrowDown",
        "arrowLeft",
        "arrowRight",
        "arrowUp",
        "back",
        "chevron",
        "chevronDown",
        "chevronUp",
        "close",
        "minus",
        "plus",
      ].sort(),
    );
  });
});

describe("icons in motion", () => {
  it("moves whole pieces of the drawing: subpaths of the outline, the facet or filled parts", () => {
    const stray = ICON_NAMES.flatMap((name) =>
      (iconMotion(name)?.parts ?? []).flat().flatMap((piece) => {
        if (piece === FACET) return iconFacet(name) === undefined ? [`${name}: no facet`] : [];
        const whole = subpaths(iconPath(name)).includes(piece) || iconFills(name).includes(piece);
        return whole ? [] : [`${name}: ${piece}`];
      }),
    );
    expect(stray).toEqual([]);
  });

  it("gives the board's motions to its twelve icons, the star and every navigation entry", () => {
    const motions = Object.fromEntries(
      ICON_NAMES.flatMap((name) => {
        const motion = iconMotion(name)?.motion;
        return motion === undefined ? [] : [[name, motion]];
      }),
    );
    expect(motions).toEqual({
      dashboards: "lift",
      explore: "turn",
      bell: "ring",
      settings: "slide",
      search: "glint",
      user: "nod",
      network: "tilt",
      dataSources: "drop",
      plus: "quarter",
      close: "quarter",
      refresh: "spin",
      check: "draw",
      starFilled: "fill",
      home: "lift",
      file: "lift",
      shieldCheck: "lift",
      members: "nod",
      ask: "tilt",
    });
  });

  it("draws a moving icon as its still picture: the same outline, facet and fills", () => {
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />);
      const svg = container.querySelector("svg");
      const body = svg?.querySelector(":scope > g.icon__body");
      expect(body, name).not.toBeNull();
      const outline = [...container.querySelectorAll("path")]
        .filter((path) => !path.classList.contains("icon__facet"))
        .filter((path) => path.getAttribute("fill") !== "currentColor")
        .map((path) => path.getAttribute("d") ?? "");
      expect(subpaths(outline.join("")).sort(), name).toEqual(subpaths(iconPath(name)).sort());
      const fills = [...container.querySelectorAll('path[fill="currentColor"]')]
        .filter((path) => !path.classList.contains("icon__facet"))
        .map((path) => path.getAttribute("d"));
      expect(fills.sort(), name).toEqual([...iconFills(name)].sort());
      const motion = iconMotion(name);
      expect(svg?.getAttribute("data-motion") ?? undefined, name).toBe(motion?.motion);
      expect(container.querySelectorAll(".icon__part").length, name).toBe(
        motion === undefined ? 0 : (motion.parts?.length ?? 1),
      );
      unmount();
    }
  });

  it("plays only on request and only where there is a motion; a 12 px drawing keeps its own", () => {
    const { container, rerender } = render(<Icon name="check" />);
    const svg = () => container.querySelector("svg");
    expect(svg()?.hasAttribute("data-play")).toBe(false);
    // The check draws along its length.
    expect(container.querySelector("path")?.getAttribute("pathLength")).toBe("1");
    rerender(<Icon name="check" play />);
    expect(svg()?.hasAttribute("data-play")).toBe(true);
    rerender(<Icon name="copy" play />);
    expect(svg()?.hasAttribute("data-play")).toBe(false);
    rerender(<Icon name="close" size="small" />);
    expect(svg()?.getAttribute("data-motion")).toBe("quarter");
    expect(container.querySelector(".icon__part path")?.getAttribute("d")).toBe(
      iconSmallPath("close"),
    );
  });

  it("drops `play` when the motion has ended, so a re-render never replays it", () => {
    const { container, rerender } = render(<Icon name="check" play />);
    const svg = () => container.querySelector("svg");
    expect(svg()?.hasAttribute("data-play")).toBe(true);
    fireEvent.animationEnd(container.querySelector(".icon__part") as Element);
    expect(svg()?.hasAttribute("data-play")).toBe(false);
    rerender(<Icon name="check" play className="x" />);
    expect(svg()?.hasAttribute("data-play")).toBe(false);
    // Asked again (off, then on): it plays once more.
    rerender(<Icon name="check" />);
    rerender(<Icon name="check" play />);
    expect(svg()?.hasAttribute("data-play")).toBe(true);
  });

  it("waits for every moving part before it drops `play`", () => {
    const { container } = render(<Icon name="network" play />);
    const svg = () => container.querySelector("svg");
    const parts = [...container.querySelectorAll(".icon__part")];
    expect(parts).toHaveLength(3);
    fireEvent.animationEnd(parts[0] as Element);
    fireEvent.animationEnd(parts[1] as Element);
    expect(svg()?.hasAttribute("data-play")).toBe(true);
    fireEvent.animationEnd(parts[2] as Element);
    expect(svg()?.hasAttribute("data-play")).toBe(false);
  });
});

const SRC = resolve(import.meta.dirname, "..");

function sources(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = resolve(dir, name);
    if (statSync(path).isDirectory()) return sources(path, pattern);
    return pattern.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const read = (path: string) => ({
  path: relative(SRC, path).replaceAll("\\", "/"),
  text: readFileSync(path, "utf8"),
});

/** The UI code (components and plain modules), without tests. */
const code = sources(SRC, /\.tsx?$/).map(read);
const files = code.filter(({ path }) => path.endsWith(".tsx"));
/** The texts of every language. */
const catalogs = sources(resolve(SRC, "i18n"), /\.json$/).map(read);

// Triangles, arrows, check marks, crosses, stars, the braille drag dots, the ellipsis menus.
const GLYPHS =
  /[\u{25be}\u{25b8}\u{25b4}\u{25b2}\u{25bc}\u{25c2}\u{25c0}\u{25b6}\u{283f}\u{2630}\u{22ee}\u{22ef}\u{2713}\u{2714}\u{2715}\u{2716}\u{2717}\u{2605}\u{2606}\u{2191}\u{2193}]/u;

/**
 * Lines of code that may hold such a character, each marked with a comment `glyph-ok: <why>` on
 * the line or the one before (keyboard keys in the shortcut help, for example).
 */
const MARKER = /glyph-ok:/;

/** Texts that may hold one: they name keys to press, not icons. */
const CATALOG_ALLOWED: ReadonlySet<string> = new Set<string>();

/** The end of the JSX tag that starts at `start`: the first `>` outside braces. */
function tagEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return i;
  }
  return text.length;
}

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

describe("icons in the UI", () => {
  it("draws icons with the icon set or as named pictures, never as text characters", () => {
    const found = code.flatMap(({ path, text }) => {
      const lines = text.split("\n");
      return lines.flatMap((line, index) =>
        GLYPHS.test(line) && !MARKER.test(line) && !MARKER.test(lines[index - 1] ?? "")
          ? [`${path}:${index + 1}`]
          : [],
      );
    });
    expect(found).toEqual([]);
  });

  it("keeps such characters out of the texts too, except where they name keys", () => {
    const found = catalogs.flatMap(({ path, text }) =>
      Object.entries(JSON.parse(text) as Record<string, string>).flatMap(([key, value]) =>
        GLYPHS.test(value) && !CATALOG_ALLOWED.has(key) ? [`${path} ${key}`] : [],
      ),
    );
    expect(found).toEqual([]);
  });

  it("hides decorative SVG drawings from screen readers, or names the picture", () => {
    const unnamed = files.flatMap(({ path, text }) =>
      [...text.matchAll(/<svg\b/g)].flatMap((match) => {
        const tag = text.slice(match.index, tagEnd(text, match.index) + 1);
        const ok =
          /aria-hidden="true"/.test(tag) ||
          (/role="img"/.test(tag) && /aria-label(ledby)?=/.test(tag));
        return ok ? [] : [`${path}:${lineOf(text, match.index)}`];
      }),
    );
    expect(unnamed).toEqual([]);
  });

  it("gives every button that shows only an icon an accessible name", () => {
    const nameless = files.flatMap(({ path, text }) =>
      [...text.matchAll(/<button\b/g)].flatMap((match) => {
        const openEnd = tagEnd(text, match.index);
        const tag = text.slice(match.index, openEnd + 1);
        const close = text.indexOf("</button>", openEnd);
        if (tag.endsWith("/>") || close === -1) return [];
        const content = text
          .slice(openEnd + 1, close)
          .replace(/<Icon\b[^>]*\/>/g, "")
          .replace(/\{[^{}]*\?\s*\(?\s*\)?\s*:\s*null\s*\}/g, "")
          .trim();
        const inner = text.slice(openEnd + 1, close).trim();
        // An icon passed in a variable (`{icon}`, `{statusIcon}`) counts as an icon too.
        const iconVariable = /^\{\s*\w*icon\w*\s*\}$/i.test(inner);
        const iconOnly = (/<Icon\b/.test(inner) && content === "") || iconVariable;
        const named = /aria-label(ledby)?=/.test(tag);
        return iconOnly && !named ? [`${path}:${lineOf(text, match.index)}`] : [];
      }),
    );
    expect(nameless).toEqual([]);
  });
});

/** Files that pass a name in a variable to `size="small"`: their prop is a SmallIconName. */
const SMALL_BY_TYPE: ReadonlySet<string> = new Set(["components/Badge.tsx"]);

/**
 * Icons the UI does not show yet, each with its reason: drawn on board Icons.dc.html for a screen
 * that places them with the new icons of its area (board KitCss087.dc.html, frame 20).
 */
const NOT_PLACED_YET: Readonly<Partial<Record<IconName, string>>> = {
  channel: "a chat contact point (Slack, Teams) in alerting",
  folderOpen: "an open folder in the folder tree of dashboards",
  layers: "the layers of the map panel",
  mapPin: "a point on the map panel",
  mail: "a mail contact point in alerting and the mail settings",
  webhook: "a webhook contact point in alerting",
  cloud: "a cloud deployment (Jira Cloud) next to a data centre one",
  server: "the server-wide sections of Verwaltung",
  report: "reports in the main navigation and their list",
  schedule: "the schedule of a report",
  tab: "the tabs of a dashboard",
};

/** Icon libraries and icon fonts: Kalzit draws its own (board KitCss087.dc.html, D18). */
const FOREIGN_ICONS =
  /^(?:lucide|lucide-react|react-icons|react-feather|feather-icons|@heroicons\/|@tabler\/icons|@phosphor-icons\/|phosphor-react|@fortawesome\/|@mui\/icons-material|@iconify\/|@radix-ui\/react-icons|@primer\/octicons|bootstrap-icons|ionicons|material-icons|material-symbols|@material-symbols\/|remixicon|boxicons)/;

/**
 * Drawings on the icon grid (24 by 24) outside the set, each with its reason. Everything else on
 * that grid is an icon and belongs in Icon.tsx.
 */
const OWN_DRAWINGS: Readonly<Record<string, string>> = {
  "features/datasources/kindMarks.tsx": "the logos of data sources: brands, not icons",
  "panels/graph/style/Swatch.tsx": "the node icons of style rules, chosen by people (D19)",
  "panels/graph/style/IconPicker.tsx": "the picker of those node icons (D19)",
  "panels/graph/layouts/LayoutGlyph.tsx": "a small picture of each graph layout",
  "panels/graph/timebar/TimeBar.tsx": "play and pause, until the set has them",
  "features/dashboards/PanelCard.tsx": "the grip to resize a panel: three ridges in a corner",
  "panels/graph/Legend.tsx": "a node's shape in the graph's legend, in its palette color",
};

/**
 * Where code draws a small square picture of its own (an SVG with a view box of 0 0 n n, n up
 * to 48): the size of an icon. The view box may be written as text, in braces or as a template.
 */
function smallDrawings(text: string): number[] {
  return [...text.matchAll(/<svg\b/g)].flatMap((match) => {
    const tag = text.slice(match.index, tagEnd(text, match.index) + 1);
    const box = /\bviewBox=(?:"([^"]*)"|\{\s*["'`]([^"'`]*)["'`]\s*\})/.exec(tag);
    const parts = (box?.[1] ?? box?.[2] ?? "").trim().split(/[\s,]+/);
    const [x, y, width, height] = parts;
    const square =
      parts.length === 4 &&
      x === "0" &&
      y === "0" &&
      width === height &&
      /^\d+(\.\d+)?$/.test(width ?? "") &&
      Number(width) <= 48;
    return square ? [match.index] : [];
  });
}

/** The sizes an icon takes (tokens.css): 16, 20 and 24 px (D20). */
const ICON_SIZES: ReadonlySet<string> = new Set([
  "var(--icon-size)",
  "var(--icon-size-lg)",
  "var(--icon-size-xl)",
]);

/** Rules that size an icon otherwise, each with its reason. */
const ICON_SIZE_EXCEPTIONS: Readonly<Record<string, string>> = {
  '.shell[data-sidebar="collapsed"] .org-switcher__chevron':
    "hidden with the org switcher's text in the collapsed sidebar (1 px, clipped)",
};

const REPO = resolve(SRC, "..", "..");

/** Files below a folder of the repository, if it exists. */
function repoFiles(dir: string, pattern: RegExp): string[] {
  const path = resolve(REPO, dir);
  try {
    return statSync(path).isDirectory() ? sources(path, pattern) : [];
  } catch {
    return [];
  }
}

/** The values of every `icon` key in a JSON document. */
function jsonIcons(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(jsonIcons);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    key === "icon" && typeof inner === "string" ? [inner] : jsonIcons(inner),
  );
}

/** The index of the bracket that closes the one at `start`. */
function closingBracket(text: string, start: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : open === "[" ? "]" : ")";
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return text.length;
}

const literals = (text: string) => [...text.matchAll(/"(\w+)"/g)].map((match) => match[1] ?? "");

/**
 * The icons a piece of code names: `name` on an Icon element (as text or the literals of its
 * expression), an `icon` prop or key (`icon="x"`, `iconEnd={...}`, `icon: "x"`, `icon?: "a" |
 * "b"`), the values of a declaration typed with IconName and what a function typed to return
 * IconName returns. Any other text that matches an icon's name does not count.
 */
function named(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/<Icon\b/g)) {
    const tag = text.slice(match.index, tagEnd(text, match.index) + 1);
    found.push(...(/\bname="(\w+)"/.exec(tag)?.slice(1) ?? []));
    const expression = /\bname=\{/.exec(tag);
    if (expression !== null) {
      const start = expression.index + expression[0].length - 1;
      found.push(...literals(tag.slice(start, closingBracket(tag, start))));
    }
  }
  for (const match of text.matchAll(/\bicon\w*="(\w+)"/gi)) found.push(match[1] ?? "");
  for (const match of text.matchAll(/\bicon\w*=\{/gi)) {
    const start = match.index + match[0].length - 1;
    found.push(...literals(text.slice(start, closingBracket(text, start))));
  }
  for (const match of text.matchAll(/\bicon\w*\??:\s*("\w+"(?:\s*\|\s*"\w+")*)/gi)) {
    found.push(...literals(match[1] ?? ""));
  }
  for (const match of text.matchAll(
    /:\s*[^=;{}]*?\b(?:Small)?IconName\b[^=;{}]*?(?<![=!<>])=(?![=>])\s*/g,
  )) {
    const start = match.index + match[0].length;
    const open = text[start];
    if (open === "{" || open === "[") {
      found.push(...literals(text.slice(start, closingBracket(text, start))));
    } else {
      found.push(...(/^"(\w+)"/.exec(text.slice(start))?.slice(1) ?? []));
    }
  }
  for (const match of text.matchAll(
    /\)\s*:\s*(?:[\w.]+\s*\|\s*)*(?:Small)?IconName(?:\s*\|\s*[\w.]+)*\s*(?:=>\s*)?\{/g,
  )) {
    const start = match.index + match[0].length - 1;
    const body = text.slice(start, closingBracket(text, start));
    for (const ret of body.matchAll(/\breturn\b([^;]*);/g)) found.push(...literals(ret[1] ?? ""));
  }
  return found.filter((name) => isIconName(name));
}

describe("the icon set in use (board KitCss087.dc.html, frame 19)", () => {
  it("draws at 12 px only the icons with a 12 px drawing of their own", () => {
    // Every other icon is drawn at 16 px or more: scaled down to 12 px its details run together.
    const tooSmall = files.flatMap(({ path, text }) =>
      [...text.matchAll(/<Icon\b/g)].flatMap((match) => {
        const tag = text.slice(match.index, tagEnd(text, match.index) + 1);
        if (!/\bsize="small"/.test(tag)) return [];
        // A name given as text, or each name an expression picks (`expanded ? "a" : "b"`).
        const names = [
          ...(/\bname="(\w+)"/.exec(tag)?.slice(1) ?? []),
          ...[...(/\bname=\{([^}]*)\}/.exec(tag)?.[1] ?? "").matchAll(/"(\w+)"/g)].map(
            (match) => match[1] ?? "",
          ),
        ];
        if (names.length === 0)
          return SMALL_BY_TYPE.has(path) ? [] : [`${path}: a name in a variable`];
        return names.flatMap((name) =>
          isIconName(name) && hasSmallDrawing(name) ? [] : [`${path}: ${name}`],
        );
      }),
    );
    expect(tooSmall).toEqual([]);
  });

  it("names only icons of the set, in code and in data files", () => {
    // Code is held by the type IconName, and no cast may get around it (isIconName checks a
    // string). Data files are not typed: every `icon` in the UI's JSON, the plugin manifests and
    // the provisioning files names an icon of the set too.
    const casts = code.flatMap(({ path, text }) =>
      /\bas\s+(?:Small)?IconName\b/.test(text) ? [path] : [],
    );
    expect(casts).toEqual([]);
    const broken: string[] = [];
    const json = [
      ...sources(SRC, /\.json$/),
      ...repoFiles("examples", /\.json$/),
      ...repoFiles("docs/examples", /\.json$/),
    ].flatMap((path) => {
      try {
        return jsonIcons(JSON.parse(readFileSync(path, "utf8"))).map((name) => ({ path, name }));
      } catch {
        // A file that does not parse could hide any icon name: it fails here.
        broken.push(relative(REPO, path).replaceAll("\\", "/"));
        return [];
      }
    });
    expect(broken).toEqual([]);
    const manifests = [
      ...repoFiles("examples", /\.(toml|ya?ml)$/),
      ...repoFiles("docs/examples", /\.(toml|ya?ml)$/),
      ...repoFiles("deploy", /\.(ya?ml)$/),
    ].flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/^\s*icon\s*[:=]\s*["']?([\w-]+)/gm)].map(
        (match) => ({ path, name: match[1] ?? "" }),
      ),
    );
    const unknown = [...json, ...manifests].flatMap(({ path, name }) =>
      isIconName(name) ? [] : [`${relative(REPO, path).replaceAll("\\", "/")}: ${name}`],
    );
    expect(unknown).toEqual([]);
  });

  it("uses every icon, or names the screen it waits for", () => {
    const used = new Set(
      code.filter(({ path }) => path !== "components/Icon.tsx").flatMap(({ text }) => named(text)),
    );
    const unused = ICON_NAMES.filter(
      (name) => !used.has(name) && NOT_PLACED_YET[name] === undefined,
    );
    expect(unused).toEqual([]);
    // The list stays short: an icon leaves it when its screen shows it.
    const placed = Object.keys(NOT_PLACED_YET).filter(
      (name) => !isIconName(name) || used.has(name),
    );
    expect(placed).toEqual([]);
    // Only places that name an icon count, not any text that happens to match one.
    expect(named('role="tab" scope="server" const x = "mail";')).toEqual([]);
    expect(
      named(
        'icon="mail" <Icon name={open ? "folderOpen" : "folder"} /> icon: "cloud" | "server"\n' +
          'const A: Record<string, IconName> = { a: "report" };\n' +
          'function f(): IconName {\n  return "tab";\n}',
      ).sort(),
    ).toEqual(["cloud", "folder", "folderOpen", "mail", "report", "server", "tab"]);
  });

  it("draws icons only from the set: no icon library, no icon font, no stray drawings", () => {
    const manifest = JSON.parse(readFileSync(resolve(SRC, "..", "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const packages = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    expect(packages.filter((name) => FOREIGN_ICONS.test(name))).toEqual([]);
    const imports = code.flatMap(({ path, text }) =>
      [...text.matchAll(/\bfrom\s+["']([^"']+)["']/g)].flatMap((match) =>
        FOREIGN_ICONS.test(match[1] ?? "") ? [`${path}: ${match[1]}`] : [],
      ),
    );
    expect(imports).toEqual([]);
    const fonts = sources(SRC, /\.css$/).flatMap((path) =>
      /font-family:[^;]*\b(?:icons?|symbols|glyphs)\b/i.test(readFileSync(path, "utf8"))
        ? [relative(SRC, path).replaceAll("\\", "/")]
        : [],
    );
    expect(fonts).toEqual([]);
    // Lucide's drawings stay where people pick them for their data: the graph's style rules.
    const lucide = code.flatMap(({ path, text }) =>
      /lucide/i.test(text) && !path.startsWith("panels/graph/style/") ? [path] : [],
    );
    expect(lucide).toEqual([]);
    const stray = code.flatMap(({ path, text }) =>
      smallDrawings(text).flatMap((index) =>
        path !== "components/Icon.tsx" && OWN_DRAWINGS[path] === undefined
          ? [`${path}:${lineOf(text, index)}`]
          : [],
      ),
    );
    expect(stray).toEqual([]);
    // The list stays short: each entry still draws such a picture.
    const gone = Object.keys(OWN_DRAWINGS).filter(
      (path) => !code.some((file) => file.path === path && smallDrawings(file.text).length > 0),
    );
    expect(gone).toEqual([]);
    // However the view box is written: as text, in braces, as a template, with commas.
    expect(smallDrawings('<svg viewBox="0 0 24 24">')).toHaveLength(1);
    expect(smallDrawings("<svg\n  viewBox={`0, 0, 16, 16`}>")).toHaveLength(1);
    expect(smallDrawings("<svg viewBox={'0 0 20 20'} />")).toHaveLength(1);
    expect(smallDrawings('<svg viewBox="0 0 1000 10">')).toHaveLength(0);
    // A view box computed from the data (a QR code, a chart) is no icon.
    const computed = ["0 0 ", "{size} ", "{size}"].join("$");
    expect(smallDrawings(`<svg viewBox={\`${computed}\`}>`)).toHaveLength(0);
  });

  it("sizes icons only in the four sizes: 16, 20 and 24 px, and 12 px with a drawing of its own", () => {
    // Board KitCss087.dc.html, D20: no free sizes. A rule that sizes an icon (`.icon`, a
    // modifier `.icon--x`, or a class given to <Icon className>) takes a size token; the 12 px
    // one only on `.icon--small`, which only icons with a 12 px drawing get (size="small").
    const classes = new Set(
      files.flatMap(({ text }) =>
        [...text.matchAll(/<Icon\b/g)].flatMap((match) => {
          const tag = text.slice(match.index, tagEnd(text, match.index) + 1);
          return (/\bclassName="([^"]+)"/.exec(tag)?.[1] ?? "").split(/\s+/).filter(Boolean);
        }),
      ),
    );
    const wrong = sources(SRC, /\.css$/).flatMap((path) => {
      const file = relative(SRC, path).replaceAll("\\", "/");
      const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((rule) => {
        const selectors = (rule[1] ?? "").split(",").map((s) => s.trim().replace(/\s+/g, " "));
        const icons = selectors.filter((selector) => {
          const last = selector.split(/[\s>+~]+/).at(-1) ?? "";
          const names = [...last.matchAll(/\.([\w-]+)/g)].map((match) => match[1] ?? "");
          return names.some((name) => /^icon(--[\w-]+)?$/.test(name) || classes.has(name));
        });
        if (icons.length === 0) return [];
        return [
          ...(rule[2] ?? "").matchAll(
            /(?:^|[;\s])((?:min-|max-)?(?:width|height)|(?:min-|max-)?(?:inline|block)-size)\s*:\s*([^;]+)/g,
          ),
        ].flatMap((declaration) => {
          const value = (declaration[2] ?? "").trim();
          const small =
            value === "var(--icon-size-small)" && icons.every((s) => s === ".icon--small");
          const hidden = icons.every((s) => ICON_SIZE_EXCEPTIONS[s] !== undefined);
          return ICON_SIZES.has(value) || small || hidden
            ? []
            : [`${file} ${icons.join(", ")}: ${declaration[1]}: ${value}`];
        });
      });
    });
    expect(wrong).toEqual([]);
  });
});
