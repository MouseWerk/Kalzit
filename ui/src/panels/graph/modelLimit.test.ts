import { describe, expect, it } from "vitest";
import type { GraphSet } from "../../api/generated/shapes";
import { buildGraphModel } from "./model";

function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 4294967296;
  };
}

/** The nodes the limit keeps, worked out by sorting: best connected first, ties in order. */
function keptBySorting(set: GraphSet, limit: number): string[] {
  const at = new Map(set.nodes.map((n, i) => [n.id, i]));
  const degree = new Array(set.nodes.length).fill(0);
  for (const e of set.edges) {
    const s = at.get(e.from);
    const t = at.get(e.to);
    if (s === undefined || t === undefined) continue;
    degree[s]++;
    degree[t]++;
  }
  const order = set.nodes.map((_, i) => i).sort((a, b) => degree[b] - degree[a] || a - b);
  const kept = new Set(order.slice(0, limit));
  return set.nodes.filter((_, i) => kept.has(i)).map((n) => n.id);
}

describe("the node limit", () => {
  it("keeps the same nodes as sorting by degree, ties in the order of the result", () => {
    const next = random(11);
    for (let round = 0; round < 60; round++) {
      const count = 1 + Math.floor(next() * 300);
      // Few distinct degrees, so most of the cut falls among ties; some ids repeat, some edges
      // end outside the result.
      const ids = Array.from({ length: count }, (_, i) =>
        round % 3 === 0 ? `id-${(i * 7919) % 1000}` : `n${i}`,
      );
      const set: GraphSet = {
        nodes: [...new Set(ids)].map((id) => ({ id, labels: ["A"], properties: {} })),
        edges: Array.from({ length: Math.floor(next() * count * 2) }, (_, e) => ({
          id: `e${e}`,
          type: "T",
          from: next() < 0.05 ? "missing" : `n${Math.floor(next() * next() * count)}`,
          to: `n${Math.floor(next() * count)}`,
          properties: {},
        })),
        schema: { labels: ["A"], edgeTypes: ["T"], propertyKeys: {} },
      };
      for (const limit of [0, 1, Math.floor(count / 3), count - 1, count, count + 5]) {
        const model = buildGraphModel([set], { nodeLimit: limit, caption: "" });
        expect(model.nodes.map((n) => n.id)).toEqual(keptBySorting(set, Math.max(0, limit)));
      }
    }
  });
});
