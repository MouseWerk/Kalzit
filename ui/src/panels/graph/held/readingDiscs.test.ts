import { describe, expect, it } from "vitest";
import { bundleWidth, discOrder, discRadius, MAX_DISCS, readingDiscs } from "./readingDiscs";

describe("groups growing while a read streams", () => {
  it("keeps each group at the place it first took", () => {
    const first = discOrder(
      [],
      [
        { id: "g:Kunde", caption: "Kunde", nodes: 10 },
        { id: "g:Produkt", caption: "Produkt", nodes: 2 },
      ],
    );
    expect(first).toEqual(["g:Kunde", "g:Produkt"]);
    // Produkt grows past Kunde and a new group comes: the places stay.
    const next = discOrder(first, [
      { id: "g:Produkt", caption: "Produkt", nodes: 90 },
      { id: "g:Lieferant", caption: "Lieferant", nodes: 3 },
      { id: "g:Kunde", caption: "Kunde", nodes: 12 },
    ]);
    expect(next).toEqual(["g:Kunde", "g:Produkt", "g:Lieferant"]);
    // Nothing new: the same order, so nothing draws again.
    expect(discOrder(next, [{ id: "g:Kunde", caption: "Kunde", nodes: 13 }])).toBe(next);
  });

  it("grows the discs with the log of their nodes and joins them by their bundles", () => {
    expect(discRadius(1_000, 1_000)).toBeGreaterThan(discRadius(10, 1_000));
    expect(discRadius(0, 0)).toBe(discRadius(0, 1));
    expect(bundleWidth(0, 10)).toBe(1.5);
    expect(bundleWidth(10, 10)).toBe(10);
    const order = ["g:A", "g:B"];
    const { discs, lines } = readingDiscs(order, {
      groups: [
        { id: "g:B", caption: "B", nodes: 5, inner: 2 },
        { id: "g:A", caption: "A", nodes: 500 },
      ],
      bundles: [
        { from: "g:A", to: "g:B", edges: 40 },
        { from: "g:A", to: "g:Gone", edges: 4 },
      ],
    });
    expect(discs.map((d) => [d.id, d.slot, d.inner])).toEqual([
      ["g:A", 0, 0],
      ["g:B", 1, 2],
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ x1: discs[0]?.x, x2: discs[1]?.x, width: 10 });
  });

  it("draws at most twelve discs", () => {
    const groups = Array.from({ length: 20 }, (_, i) => ({
      id: `g:${i}`,
      caption: String(i),
      nodes: i + 1,
    }));
    const order = discOrder([], groups);
    expect(readingDiscs(order, { groups }).discs).toHaveLength(MAX_DISCS);
  });
});
