import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../api/generated/shapes";
import { runStoredStep } from "../../panels/graph/exploration/api";
import { useExploration } from "../../panels/graph/exploration/useExploration";
import { useExplorerOnOpen } from "../../panels/graph/exploration/useExplorerOnOpen";
import { buildGraphModel } from "../../panels/graph/model";
import type { Explorer } from "../../panels/graph/useExplorer";
import { EMPTY_VIEW_STATE } from "../../panels/graph/viewState";
import type { ExplorationHost } from "../../panels/host";
import { useSavedHere } from "./useSavedHere";

vi.mock("../../panels/graph/exploration/api", () => ({ runStoredStep: vi.fn() }));
const step = vi.mocked(runStoredStep);

const ANA: GraphSet = {
  nodes: [{ id: "4:1", labels: ["Customer"], properties: { name: "Ana" } }],
  edges: [],
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
} as unknown as GraphSet;

const STORED = {
  datasourceId: "ds",
  keys: { Customer: "name" },
  nodes: [{ id: "saved-ana", label: "Customer", value: "Ana" }],
  steps: [{ node: "saved-ana", limit: 1 }],
  view: { pinned: [], camera: null },
};

const model = buildGraphModel([ANA], { nodeLimit: 100, caption: "" });

function explorer(results: object): Explorer {
  return {
    steps: [],
    unavailable: null,
    kind: "neo4j",
    datasourceId: "ds",
    pending: null,
    error: null,
    settings: { limit: 25, types: [], direction: "both" },
    setSettings: vi.fn(),
    expand: vi.fn(),
    more: vi.fn(),
    cancel: vi.fn(),
    undo: vi.fn(),
    backTo: vi.fn(),
    remove: vi.fn(),
    putBack: vi.fn(),
    adopt: vi.fn(),
    restored: null,
    restore: vi.fn(),
    communities: vi.fn(),
    results,
  };
}

/** Explore's page and its graph panel, as they pass the open exploration along. */
function setup(results: object) {
  const switchOn = vi.fn();
  const hook = renderHook(
    (props: { openId: string | null }) => {
      const [fresh, markSaved] = useSavedHere(props.openId);
      const host: ExplorationHost | undefined =
        props.openId === null
          ? undefined
          : {
              orgId: "org",
              analysisId: props.openId,
              title: props.openId,
              stored: STORED,
              mayWrite: true,
              mayShare: false,
              register: vi.fn(),
              fresh,
            };
      const exploration = useExploration({
        host,
        explorer: explorer(results),
        timeRange: { from: 0, to: 3_600_000 },
        model,
        view: () => EMPTY_VIEW_STATE,
        apply: vi.fn(),
        camera: () => null,
        setCamera: vi.fn(),
      });
      useExplorerOnOpen(
        exploration.stored === null ? null : (host?.analysisId ?? null),
        host?.fresh === true,
        switchOn,
      );
      return { markSaved, fresh };
    },
    { initialProps: { openId: null as string | null } },
  );
  return { ...hook, switchOn };
}

beforeEach(() => {
  step.mockReset();
  step.mockResolvedValue({ node: "missing" } as never);
});

describe("an exploration saved on this screen", () => {
  it("is drawn already while open, and replays and switches the explorer on when opened again", async () => {
    // The same query's results stay the same object (they come from the query cache).
    const results = {};
    const { result, rerender, switchOn } = setup(results);

    // Saved here: the save marks it and opens it in one go; its steps are on screen.
    act(() => {
      result.current.markSaved("x");
      rerender({ openId: "x" });
    });
    expect(result.current.fresh).toBe(true);
    expect(step).not.toHaveBeenCalled();
    expect(switchOn).not.toHaveBeenCalled();

    // Another exploration opens: it replays and switches the explorer on.
    rerender({ openId: "y" });
    expect(result.current.fresh).toBe(false);
    await waitFor(() => expect(step).toHaveBeenCalledTimes(1));
    expect(switchOn).toHaveBeenCalledTimes(1);

    // The first one, opened again from the list, is no longer the one just saved.
    rerender({ openId: "x" });
    expect(result.current.fresh).toBe(false);
    await waitFor(() => expect(step).toHaveBeenCalledTimes(2));
    expect(switchOn).toHaveBeenCalledTimes(2);
  });
});
