import { describe, expect, it } from "vitest";
import {
  arrange,
  clampSize,
  compact,
  type DragPreview,
  keyboardTarget,
  landing,
  layoutKey,
  moveWithin,
  type Placed,
  previewFor,
  resizeWithin,
} from "./gridEngine";
import { arrangeInSection, layoutSections } from "./layout";
import { clampGrid, GRID_COLUMNS, type GridPos, MIN_PANEL_WIDTH, type PanelModel } from "./model";

const box = (id: string, x: number, y: number, w: number, h: number): Placed => ({
  id,
  grid: { x, y, w, h },
});

/** The places by id, for readable expectations. */
const places = (items: readonly Placed[]) =>
  Object.fromEntries(items.map((p) => [p.id, [p.grid.x, p.grid.y, p.grid.w, p.grid.h]]));

function overlapping(items: readonly Placed[]): string[] {
  const found: string[] = [];
  items.forEach((a, i) => {
    for (const b of items.slice(i + 1)) {
      const g = a.grid;
      const o = b.grid;
      if (g.x < o.x + o.w && o.x < g.x + g.w && g.y < o.y + o.h && o.y < g.y + g.h) {
        found.push(`${a.id}/${b.id}`);
      }
    }
  });
  return found;
}

/** Panels inside the grid: columns, widths and heights as the server accepts them. */
function inBounds(items: readonly Placed[]) {
  return items.every(
    (p) =>
      p.grid.x >= 0 &&
      p.grid.y >= 0 &&
      p.grid.w >= 1 &&
      p.grid.x + p.grid.w <= GRID_COLUMNS &&
      p.grid.h >= 1 &&
      Number.isInteger(p.grid.x + p.grid.y + p.grid.w + p.grid.h),
  );
}

/** A small seeded random source (mulberry32), so every run sees the same sequences. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("moving a panel", () => {
  it("pushes the panel it covers down, and that one pushes the next (a chain)", () => {
    const items = [box("a", 0, 0, 12, 4), box("b", 12, 0, 12, 4), box("c", 12, 4, 12, 4)];
    // A goes onto B's place: B goes below A, C below B.
    expect(places(moveWithin(items, "a", { x: 12, y: 0, w: 12, h: 4 }))).toEqual({
      a: [12, 0, 12, 4],
      b: [12, 4, 12, 4],
      c: [12, 8, 12, 4],
    });
  });

  it("swaps with the panel below once it is dragged onto that panel's top", () => {
    const items = [box("a", 0, 0, 12, 8), box("b", 0, 8, 12, 8)];
    // Partway down nothing changes yet: A floats back up and B stays below it.
    expect(places(moveWithin(items, "a", { x: 0, y: 4, w: 12, h: 8 }))).toEqual(places(items));
    expect(places(moveWithin(items, "a", { x: 0, y: 8, w: 12, h: 8 }))).toEqual({
      a: [0, 8, 12, 8],
      b: [0, 0, 12, 8],
    });
  });

  it("swaps with the panel above in one row up", () => {
    const items = [box("a", 0, 0, 12, 8), box("b", 0, 8, 12, 8)];
    expect(places(moveWithin(items, "b", { x: 0, y: 7, w: 12, h: 8 }))).toEqual({
      a: [0, 8, 12, 8],
      b: [0, 0, 12, 8],
    });
  });

  it("floats up into free space: a panel dropped below everything lands right under it", () => {
    const items = [box("a", 0, 0, 24, 4), box("b", 0, 4, 12, 4)];
    expect(places(moveWithin(items, "b", { x: 12, y: 30, w: 12, h: 4 }))).toEqual({
      a: [0, 0, 24, 4],
      b: [12, 4, 12, 4],
    });
  });

  it("closes the gap a moved panel leaves", () => {
    const items = [box("a", 0, 0, 12, 4), box("b", 0, 4, 12, 4), box("c", 12, 0, 12, 4)];
    expect(places(moveWithin(items, "a", { x: 12, y: 4, w: 12, h: 4 }))).toEqual({
      a: [12, 4, 12, 4],
      b: [0, 0, 12, 4],
      c: [12, 0, 12, 4],
    });
  });

  it("keeps a wide panel inside the columns and pushes every panel under it", () => {
    const items = [box("a", 0, 0, 8, 4), box("b", 8, 0, 8, 4), box("c", 16, 0, 8, 4)];
    const wide = [...items, box("w", 0, 4, 24, 2)];
    // Asked for column 5: a full-width panel can only start at column 1.
    const moved = moveWithin(wide, "w", { x: 4, y: 0, w: 24, h: 2 });
    expect(places(moved)).toEqual({
      w: [0, 0, 24, 2],
      a: [0, 2, 8, 4],
      b: [8, 2, 8, 4],
      c: [16, 2, 8, 4],
    });
  });

  it("stops at the last column on the right and the first on the left", () => {
    const items = [box("a", 0, 0, 6, 4), box("b", 6, 0, 6, 4)];
    expect(
      moveWithin(items, "a", { x: 30, y: 0, w: 6, h: 4 }).find((p) => p.id === "a")?.grid.x,
    ).toBe(GRID_COLUMNS - 6);
    expect(
      moveWithin(items, "b", { x: -5, y: 0, w: 6, h: 4 }).find((p) => p.id === "b")?.grid.x,
    ).toBe(0);
  });

  it("keeps every panel that does not move as the same object", () => {
    const items = [box("a", 0, 0, 12, 4), box("b", 12, 0, 12, 4), box("c", 0, 4, 12, 4)];
    const moved = moveWithin(items, "c", { x: 1, y: 4, w: 12, h: 4 });
    expect(moved[0]).toBe(items[0]);
    expect(moved[1]).toBe(items[1]);
    expect(moved[2]).not.toBe(items[2]);
    // Arranging a panel where it is changes nothing in a compact section.
    const same = arrange(items, "b", { x: 12, y: 0, w: 12, h: 4 });
    expect(same.every((p, i) => p === items[i])).toBe(true);
  });

  it("leaves an unknown panel id alone", () => {
    const items = [box("a", 0, 0, 12, 4)];
    expect(moveWithin(items, "zz", { x: 3, y: 3, w: 3, h: 3 })).toEqual(items);
  });
});

describe("resizing a panel", () => {
  it("pushes the panels below down and never narrows a neighbour on the right", () => {
    const items = [box("a", 0, 0, 12, 4), box("b", 12, 0, 12, 4), box("c", 0, 4, 12, 4)];
    expect(places(resizeWithin(items, "a", { w: 16, h: 6 }))).toEqual({
      a: [0, 0, 16, 6],
      b: [12, 6, 12, 4],
      c: [0, 6, 12, 4],
    });
  });

  it("lets the panels below float up when it gets shorter", () => {
    const items = [box("a", 0, 0, 12, 8), box("b", 0, 8, 12, 4)];
    expect(places(resizeWithin(items, "a", { w: 12, h: 3 }))).toEqual({
      a: [0, 0, 12, 3],
      b: [0, 3, 12, 4],
    });
  });

  it("keeps the corner: the width ends at the last column, never below the minimum", () => {
    expect(clampSize({ x: 20, y: 2, w: 10, h: 4 })).toEqual({ x: 20, y: 2, w: 4, h: 4 });
    expect(clampSize({ x: 0, y: 0, w: 0, h: 0 }).w).toBe(MIN_PANEL_WIDTH);
    const items = [box("a", 18, 0, 6, 4)];
    expect(resizeWithin(items, "a", { w: 12, h: 4 })[0]?.grid).toEqual({ x: 18, y: 0, w: 6, h: 4 });
  });

  it("is what arrange does at the panel's own corner", () => {
    const items = [box("a", 0, 0, 12, 4), box("b", 0, 4, 12, 4)];
    expect(arrange(items, "a", { x: 0, y: 0, w: 12, h: 6 })).toEqual(
      resizeWithin(items, "a", { w: 12, h: 6 }),
    );
  });
});

describe("compacting a section", () => {
  it("floats panels up, keeping their order in each column", () => {
    const items = [box("a", 0, 5, 12, 4), box("b", 0, 20, 12, 4), box("c", 12, 9, 12, 2)];
    expect(places(compact(items))).toEqual({
      a: [0, 0, 12, 4],
      b: [0, 4, 12, 4],
      c: [12, 0, 12, 2],
    });
  });

  it("separates panels that overlap in an old or hand-written layout", () => {
    const items = [box("a", 0, 0, 12, 4), box("b", 6, 2, 12, 4)];
    const out = compact(items);
    expect(overlapping(out)).toEqual([]);
    expect(places(out)).toEqual({ a: [0, 0, 12, 4], b: [6, 4, 12, 4] });
  });
});

describe("the arrange keys", () => {
  it("move down past the panel below, where a drag that far would land", () => {
    const items = [box("a", 0, 0, 12, 8), box("b", 0, 8, 12, 8), box("c", 12, 0, 12, 8)];
    const target = keyboardTarget(items, "a", { x: 0, y: 1, w: 12, h: 8 });
    expect(target).toEqual({ x: 0, y: 8, w: 12, h: 8 });
    expect(landing(items, "a", target)).toEqual({ x: 0, y: 8, w: 12, h: 8 });
    // The same cell by the pointer gives the same layout.
    expect(arrange(items, "a", target)).toEqual(moveWithin(items, "a", target));
  });

  it("leave a panel with nothing below it where it is, and take every other key as asked", () => {
    const items = [box("a", 0, 0, 12, 8), box("b", 0, 8, 12, 8)];
    expect(keyboardTarget(items, "b", { x: 0, y: 9, w: 12, h: 8 })).toEqual({
      x: 0,
      y: 9,
      w: 12,
      h: 8,
    });
    expect(landing(items, "b", { x: 0, y: 9, w: 12, h: 8 })).toEqual(items[1]?.grid);
    for (const asked of [
      { x: 1, y: 0, w: 12, h: 8 },
      { x: 0, y: 0, w: 13, h: 8 },
      { x: 0, y: 0, w: 12, h: 9 },
    ]) {
      expect(keyboardTarget(items, "a", asked)).toEqual(asked);
    }
  });
});

describe("a drag's preview, Escape and repeats", () => {
  it("previews from the layout at the start and restores it on Escape", () => {
    const base = [box("a", 0, 0, 12, 4), box("b", 12, 0, 12, 4), box("c", 0, 4, 24, 4)];
    const before = JSON.stringify(base);
    // Each target cell is laid out from the start layout, never from the last preview.
    const cells: GridPos[] = [
      { x: 4, y: 0, w: 12, h: 4 },
      { x: 8, y: 0, w: 12, h: 4 },
      { x: 12, y: 0, w: 12, h: 4 },
      { x: 12, y: 6, w: 12, h: 4 },
    ];
    const previews = cells.map((cell) => moveWithin(base, "a", cell));
    for (const preview of previews) {
      expect(overlapping(preview)).toEqual([]);
    }
    expect(places(previews[2] ?? [])).toEqual({
      a: [12, 0, 12, 4],
      b: [12, 4, 12, 4],
      c: [0, 8, 24, 4],
    });
    // The engine never changes its input: Escape draws the start layout again, as it was.
    expect(JSON.stringify(base)).toBe(before);
    expect(arrange(base, "a", base[0]?.grid as GridPos)).toEqual(base);
  });

  it("arranges a repeated panel as one panel, as stored, and leaves other sections alone", () => {
    const panel = (id: string, grid: GridPos, extra: Partial<PanelModel> = {}): PanelModel => ({
      id,
      type: "stat",
      title: id,
      grid,
      targets: [],
      transformations: [],
      options: {},
      fieldConfig: {},
      ...extra,
    });
    const rows = [{ id: "r", title: "R", collapsed: false }];
    const panels = [
      panel(
        "rep",
        { x: 0, y: 0, w: 8, h: 4 },
        {
          repeat: { variable: "host", direction: "horizontal" },
        },
      ),
      panel("b", { x: 8, y: 0, w: 8, h: 4 }),
      panel("in-row", { x: 0, y: 0, w: 8, h: 4 }, { rowId: "r" }),
    ];
    const moved = arrangeInSection(panels, "b", { x: 0, y: 0, w: 8, h: 4 }, rows);
    expect(moved.find((p) => p.id === "rep")?.grid).toEqual({ x: 0, y: 4, w: 8, h: 4 });
    expect(moved.find((p) => p.id === "rep")?.repeat).toEqual({
      variable: "host",
      direction: "horizontal",
    });
    // A panel of another section is never pushed.
    expect(moved.find((p) => p.id === "in-row")).toBe(panels[2]);
    // In edit mode the repeated panel is still drawn once, at its stored place.
    const sections = layoutSections(moved, rows, { host: ["a", "b", "c"] }, false);
    expect(sections[0]?.panels.filter((p) => p.panel.id === "rep")).toHaveLength(1);
  });
});

describe("the preview of a drag", () => {
  const stored = [box("a", 0, 0, 12, 4), box("b", 12, 0, 12, 4), box("c", 0, 4, 12, 4)];

  it("goes on from the layout the drag started on", () => {
    const first = previewFor(null, stored, "a", { x: 12, y: 0, w: 12, h: 4 });
    expect(first.preview?.base).toBe(stored);
    expect(first.landing).toEqual({ x: 12, y: 0, w: 12, h: 4 });
    // Another layout stored meanwhile does not change the running drag's start.
    const second = previewFor(first.preview, [], "a", { x: 12, y: 4, w: 12, h: 4 });
    expect(second.preview?.base).toBe(stored);
    expect(second.preview?.baseKey).toBe(first.preview?.baseKey);
  });

  it("starts a new drag from the layout a drop still settling puts in place", () => {
    const dropped = previewFor(null, stored, "a", { x: 12, y: 0, w: 12, h: 4 }).preview;
    const settling = { ...(dropped as DragPreview), settling: true };
    const settled = arrange(stored, "a", { x: 12, y: 0, w: 12, h: 4 });
    // The drop is not in the stored layout yet; the next drag of the same panel or another one
    // starts where the panels stand on screen.
    for (const id of ["a", "b"]) {
      const at = settled.find((p) => p.id === id)?.grid as GridPos;
      const next = previewFor(settling, stored, id, { ...at, x: at.x === 0 ? 1 : at.x - 1 });
      expect(next.preview?.settling).toBe(false);
      expect(layoutKey(next.preview?.base ?? [])).toBe(layoutKey(settled));
      expect(next.preview?.baseKey).toBe(layoutKey(settled));
    }
  });

  it("shows the layout from before the drag when the pointer is back on the start cell", () => {
    // Stored with a gap: a move compacts, the start cell keeps everything as it was.
    const gappy = [box("a", 0, 0, 12, 4), box("b", 0, 10, 12, 4)];
    const away = previewFor(null, gappy, "b", { x: 12, y: 10, w: 12, h: 4 });
    expect(away.landing).toEqual({ x: 12, y: 0, w: 12, h: 4 });
    const back = previewFor(away.preview, gappy, "b", { x: 0, y: 10, w: 12, h: 4 });
    expect(back.preview).toBeNull();
    expect(back.landing).toEqual({ x: 0, y: 10, w: 12, h: 4 });
    // While a drop settles, the start cell keeps that drop's preview.
    const settling = { ...(away.preview as DragPreview), settling: true };
    const again = previewFor(settling, gappy, "b", { x: 12, y: 0, w: 12, h: 4 });
    expect(again.preview).toBe(settling);
    expect(previewFor(away.preview, gappy, "b", null)).toEqual({
      preview: null,
      landing: undefined,
    });
  });
});

describe("an arrange that leaves the panel where it is", () => {
  const panel = (id: string, grid: GridPos): PanelModel => ({
    id,
    type: "stat",
    title: id,
    grid,
    targets: [],
    transformations: [],
    options: {},
    fieldConfig: {},
  });
  // A gap above B, as a loaded dashboard may have: a real change would close it.
  const panels = [
    panel("a", { x: 0, y: 0, w: 12, h: 4 }),
    panel("b", { x: 12, y: 6, w: 12, h: 4 }),
  ];

  it("changes nothing and does not compact the section", () => {
    for (const grid of [
      { x: 0, y: 0, w: 12, h: 4 },
      { x: -1, y: 0, w: 12, h: 4 },
      { x: 0, y: 1, w: 12, h: 4 },
    ]) {
      expect(arrangeInSection(panels, "a", grid, [])).toBe(panels);
    }
    expect(arrangeInSection(panels, "zz", { x: 0, y: 0, w: 2, h: 2 }, [])).toBe(panels);
  });

  it("compacts the section on a real change", () => {
    const moved = arrangeInSection(panels, "a", { x: 0, y: 0, w: 10, h: 4 }, []);
    expect(moved).not.toBe(panels);
    expect(moved.find((p) => p.id === "b")?.grid.y).toBe(0);
  });
});

describe("any sequence of moves and resizes", () => {
  it("never leaves two panels overlapping or a panel outside the grid", () => {
    const random = seeded(20261209);
    const int = (n: number) => Math.floor(random() * n);
    for (let layout = 0; layout < 60; layout++) {
      // A random start, overlaps allowed: the first change sorts them out.
      let items: Placed[] = Array.from({ length: 2 + int(10) }, (_, i) => {
        const w = 2 + int(14);
        return box(`p${i}`, int(GRID_COLUMNS - w + 1), int(20), w, 2 + int(8));
      });
      for (let step = 0; step < 25; step++) {
        const target = items[int(items.length)] as Placed;
        const g = target.grid;
        const move = random() < 0.6;
        const asked = move
          ? { ...g, x: g.x + int(13) - 6, y: g.y + int(13) - 6 }
          : { ...g, w: g.w + int(9) - 4, h: g.h + int(9) - 4 };
        items = arrange(items, target.id, asked);
        const now = items.find((p) => p.id === target.id)?.grid as GridPos;
        if (move) {
          // A move keeps the column and width asked for (within the grid); only y floats.
          const clamped = clampGrid(asked);
          expect([now.x, now.w]).toEqual([clamped.x, clamped.w]);
        } else {
          // A resize keeps the column and never moves the panel down (the section is compact
          // after the first step). It may float up: narrower, it can leave the columns of the
          // panel that held it.
          expect(now.x).toBe(g.x);
          if (step > 0) expect(now.y).toBeLessThanOrEqual(g.y);
        }
        expect(overlapping(items)).toEqual([]);
        expect(inBounds(items)).toBe(true);
        // Compact: no panel can float further up.
        expect(compact(items)).toEqual(items);
      }
    }
  });

  it("is stable: the same panels and target give the same layout, in any input order", () => {
    const random = seeded(7);
    const int = (n: number) => Math.floor(random() * n);
    for (let round = 0; round < 40; round++) {
      const items = compact(
        Array.from({ length: 3 + int(8) }, (_, i) =>
          box(`p${i}`, int(16), int(30), 2 + int(8), 2 + int(6)),
        ),
      );
      const id = `p${int(items.length)}`;
      const target = { x: int(20), y: int(30), w: 2 + int(10), h: 2 + int(6) };
      const once = arrange(items, id, target);
      expect(arrange(items, id, target)).toEqual(once);
      const reversed = arrange([...items].reverse(), id, target);
      expect(layoutKey(reversed)).toBe(layoutKey(once));
    }
  });
});
