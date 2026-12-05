import { describe, expect, it, vi } from "vitest";
import type { ExplorationSource } from "../../panels/host";
import { draftCounts, draftOf } from "./explorationDraft";

/** A graph panel's source as useExploration registers it, with two labels on screen. */
function source(): ExplorationSource & { capture: ReturnType<typeof vi.fn> } {
  return {
    suggestions: (chosen = {}) => [
      {
        label: "Customer",
        key: chosen.Customer === null ? null : "email",
        unique: ["email"],
        nodes: 2,
      },
      { label: "Order", key: null, unique: [], nodes: 1 },
    ],
    capture: vi.fn((keys: Readonly<Record<string, string | null>>) => ({
      datasourceId: "ds",
      keys: { ...keys },
      nodes: [{ id: "4:1", label: "Customer", value: "ada@example.org" }],
      steps: [{ node: "4:1", limit: 25 }],
      view: { pinned: ["4:1"], selected: ["4:1"] },
    })),
  };
}

describe("the exploration part of the save dialog", () => {
  it("settles each label's key, then captures the exploration once with them", () => {
    const panel = source();
    const draft = draftOf(panel, { Customer: "phone" });
    expect(draft.keys).toEqual({ Customer: "email", Order: null });
    expect(panel.capture).toHaveBeenCalledTimes(1);
    expect(panel.capture).toHaveBeenCalledWith({ Customer: "email", Order: null });
    expect(draftCounts(draft)).toEqual({ steps: 1, nodes: 1, pinned: 1, selected: 1, hidden: 0 });
  });

  it("keeps the internal id where it is chosen", () => {
    const draft = draftOf(source(), { Customer: null });
    expect(draft.keys.Customer).toBeNull();
  });
});
