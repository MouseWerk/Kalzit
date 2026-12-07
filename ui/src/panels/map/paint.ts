import { bundledWidth, type ClusterLevel } from "./cluster";
import { EDGE_WIDTH } from "./graphStyle";
import { type Size, type View, worldPixels } from "./projection";

/**
 * Draws the points, bundles and their lines on a canvas: thousands of marks cost one drawing per
 * frame instead of thousands of elements. The colours, widths and fonts are the ones map.css gives
 * the SVG marks (`.map__dot`, `.map__count`, `.map__edge`), read from a hidden copy of those
 * elements (`readStyles`), so themes, the light and dark variants and forced colours stay in
 * the stylesheet.
 */

/** How the marks of one tone class look. */
export interface ToneStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  /** The number on a bundle. */
  countFill: string;
}

export interface PaintStyles {
  tones: Map<string, ToneStyle>;
  /** The colour of the lines; empty when the probe had none, and then no line is drawn. */
  edge: string;
  /** The canvas font of a bundle's number; empty when the probe had none, and then no number. */
  countFont: string;
  countSize: number;
}

export interface PaintLayer {
  level: ClusterLevel;
}

/**
 * Reads the styles from the hidden probe: one `g.map__mark.<tone>` per tone with a
 * `circle.map__dot` and a `text.map__count`, and a `line.map__edge`.
 */
export function readStyles(probe: Element): PaintStyles {
  const tones = new Map<string, ToneStyle>();
  for (const mark of probe.querySelectorAll<SVGGElement>("[data-tone]")) {
    const dot = mark.querySelector(".map__dot");
    const count = mark.querySelector(".map__count");
    if (dot === null || count === null) continue;
    const d = getComputedStyle(dot);
    const c = getComputedStyle(count);
    tones.set(mark.dataset.tone ?? "", {
      fill: d.fill,
      stroke: d.stroke,
      strokeWidth: Number.parseFloat(d.strokeWidth) || 0,
      countFill: c.fill,
    });
  }
  const edge = probe.querySelector(".map__edge");
  const count = probe.querySelector(".map__count");
  const c = count === null ? null : getComputedStyle(count);
  const countSize = c === null ? 12 : Number.parseFloat(c.fontSize) || 12;
  return {
    tones,
    edge: edge === null ? "" : getComputedStyle(edge).stroke,
    countFont: c === null ? "" : `${c.fontWeight} ${countSize}px ${c.fontFamily}`,
    countSize,
  };
}

/**
 * Paints `layers` (back to front) in `view`: per layer its lines, then its circles in their order,
 * each bundle's number right after its circle. Marks off the panel are skipped.
 */
export function paintLayers(
  context: CanvasRenderingContext2D,
  layers: readonly PaintLayer[],
  view: View,
  size: Size,
  styles: PaintStyles,
  formatCount: (count: number) => string,
): number {
  const scale = worldPixels(view.zoom);
  const ox = size.width / 2 - view.center.x * scale;
  const oy = size.height / 2 - view.center.y * scale;
  const { width, height } = size;
  let drawn = 0;
  context.lineCap = "round";
  if (styles.countFont !== "") context.font = styles.countFont;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  for (const { level } of layers) {
    // Lines under the circles, in the edge colour, wider for more edges.
    if (level.lines.length > 0 && styles.edge !== "") {
      context.strokeStyle = styles.edge;
      for (const line of level.lines) {
        const x1 = line.from.wx * scale + ox;
        const y1 = line.from.wy * scale + oy;
        const x2 = line.to.wx * scale + ox;
        const y2 = line.to.wy * scale + oy;
        if (
          (x1 < 0 && x2 < 0) ||
          (y1 < 0 && y2 < 0) ||
          (x1 > width && x2 > width) ||
          (y1 > height && y2 > height)
        ) {
          continue;
        }
        context.lineWidth = bundledWidth(EDGE_WIDTH, line.edges.length);
        context.beginPath();
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        context.stroke();
      }
    }
    let style: ToneStyle | undefined;
    let tone: string | null = null;
    const { clusters } = level;
    for (const cluster of clusters) {
      const x = cluster.wx * scale + ox;
      const y = cluster.wy * scale + oy;
      const r = cluster.radius;
      const reach = r + 4;
      if (x < -reach || y < -reach || x > width + reach || y > height + reach) continue;
      if (cluster.tone !== tone) {
        tone = cluster.tone;
        // A tone the probe does not hold takes the plain one, which it always holds.
        style = styles.tones.get(tone) ?? styles.tones.get("");
        if (style !== undefined) {
          context.strokeStyle = style.stroke;
          context.lineWidth = style.strokeWidth;
        }
      }
      // Without a style read from the stylesheet nothing is drawn rather than a made-up colour.
      if (style === undefined) continue;
      context.fillStyle = style.fill;
      context.beginPath();
      context.arc(x, y, r, 0, 2 * Math.PI);
      context.fill();
      if (style.strokeWidth > 0) context.stroke();
      drawn++;
      if (cluster.points.length > 1 && styles.countFont !== "") {
        // The number lies on its own circle, under the circles drawn after it, as in SVG, where
        // it is placed with dy 0.35em from its baseline.
        context.fillStyle = style.countFill;
        context.fillText(formatCount(cluster.points.length), x, y + 0.35 * styles.countSize);
      }
    }
  }
  return drawn;
}
