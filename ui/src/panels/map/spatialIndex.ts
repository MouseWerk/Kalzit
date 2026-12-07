/**
 * A grid over circles in world units, for finding the circle under the pointer without looking at
 * every circle: each circle is filed in the cells its box touches, a lookup reads one cell. Built
 * once per zoom (the circles' pixel radii turn into world units there); panning keeps it.
 */

export interface Circle {
  /** World position. */
  wx: number;
  wy: number;
  /** Radius in pixels at the index's zoom, the outline included. */
  radius: number;
}

export class CircleIndex<T extends Circle> {
  private readonly cells = new Map<number, number[]>();
  private readonly cell: number;
  private readonly side: number;
  private readonly scale: number;
  private readonly pad: number;
  readonly items: readonly T[];

  /**
   * `items` in the order they are drawn: of overlapping circles, the later one lies on top and is
   * the one a lookup finds. `scale` is the world's width in pixels at the zoom.
   */
  constructor(
    items: readonly T[],
    scale: number,
    /** Pixels added to every radius: the outline a circle is drawn with. */
    pad = 0,
    cellPixels = 32,
  ) {
    this.items = items;
    this.scale = scale;
    this.pad = pad;
    // At most 2^26 cells per side keeps a cell key an exact number.
    this.cell = Math.max(cellPixels, scale / 2 ** 26) / scale;
    this.side = Math.ceil(1 / this.cell) + 4;
    items.forEach((item, index) => {
      const r = (item.radius + pad) / scale;
      const [x0, x1] = [this.cellOf(item.wx - r), this.cellOf(item.wx + r)];
      const [y0, y1] = [this.cellOf(item.wy - r), this.cellOf(item.wy + r)];
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const key = cx * this.side + cy;
          const inCell = this.cells.get(key);
          if (inCell === undefined) {
            this.cells.set(key, [index]);
          } else {
            inCell.push(index);
          }
        }
      }
    });
  }

  private cellOf(world: number): number {
    // Positions just off the world (a circle's edge) still get a cell of their own.
    return Math.max(0, Math.min(this.side - 1, Math.floor(world / this.cell) + 2));
  }

  /** The index of the top circle that holds the world point, or -1. */
  hit(wx: number, wy: number): number {
    const found = this.cells.get(this.cellOf(wx) * this.side + this.cellOf(wy));
    if (found === undefined) return -1;
    let best = -1;
    for (const index of found) {
      if (index <= best) continue;
      const item = this.items[index] as T;
      const dx = (item.wx - wx) * this.scale;
      const dy = (item.wy - wy) * this.scale;
      const r = item.radius + this.pad;
      if (dx * dx + dy * dy <= r * r) {
        best = index;
      }
    }
    return best;
  }
}
