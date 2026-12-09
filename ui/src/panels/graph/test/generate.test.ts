import { describe, expect, it } from "vitest";
import { generateGraph, graphFingerprint } from "./generate";

/**
 * The generator stays the same, and the same as the server's benchmarks use
 * (server/benches/graph/dataset.rs, FINGERPRINT_10K, which the benchmark checks together with the
 * fingerprint of the whole section 11 dataset): a change to either generator changes this value
 * and needs the other generator changed the same way. A tenth of the dataset keeps the test fast.
 */
describe("the graph generator", () => {
  it("makes the graph the server's benchmarks build", () => {
    const set = generateGraph(10_000, 50_000, 1);
    expect(set.nodes).toHaveLength(10_000);
    expect(set.edges).toHaveLength(50_000);
    expect(graphFingerprint(set)).toBe(0x1ea87ae8);
  });

  it("depends on the seed", () => {
    expect(graphFingerprint(generateGraph(1_000, 5_000, 2))).not.toBe(
      graphFingerprint(generateGraph(1_000, 5_000, 1)),
    );
  });
});
