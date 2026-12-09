import { describe, expect, it } from "vitest";
import { generateGraph, graphFingerprint, SECTION_11 } from "./generate";

/**
 * The section 11 dataset stays the same graph, and the same as the server's benchmarks build
 * (server/benches/graph/dataset.rs, FINGERPRINT): a change to either generator changes this value
 * and needs the other generator changed the same way.
 */
describe("the section 11 dataset", () => {
  it("is the graph the server's benchmarks build", () => {
    const set = generateGraph(SECTION_11.nodes, SECTION_11.edges, SECTION_11.seed);
    expect(set.nodes).toHaveLength(100_000);
    expect(set.edges).toHaveLength(500_000);
    expect(graphFingerprint(set)).toBe(0x015626ef);
  });

  it("depends on the seed", () => {
    expect(graphFingerprint(generateGraph(1_000, 5_000, 2))).not.toBe(
      graphFingerprint(generateGraph(1_000, 5_000, 1)),
    );
  });
});
