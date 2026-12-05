import { act, render, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api/client";
import type { GraphSet } from "../../../api/generated/shapes";
import type { ExplorationHost, ExplorationSource } from "../../host";
import { buildGraphModel } from "../model";
import type { Explorer } from "../useExplorer";
import { EMPTY_VIEW_STATE } from "../viewState";
import { runStoredStep } from "./api";
import { useExploration } from "./useExploration";

vi.mock("./api", () => ({ runStoredStep: vi.fn() }));
const step = vi.mocked(runStoredStep);

const ANA: GraphSet = {
  nodes: [{ id: "4:1", labels: ["Customer"], properties: { name: "Ana" } }],
  edges: [],
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
} as unknown as GraphSet;

const ORDER: GraphSet = {
  nodes: [
    { id: "4:1", labels: ["Customer"], properties: { name: "Ana" } },
    { id: "4:7", labels: ["Order"], properties: { number: "A-1001" } },
  ],
  edges: [{ id: "5:1", type: "PLACED", from: "4:1", to: "4:7", properties: {} }],
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
} as unknown as GraphSet;

const STORED = {
  datasourceId: "ds",
  keys: { Customer: "name" },
  nodes: [{ id: "saved-ana", label: "Customer", value: "Ana" }],
  steps: [
    { node: "saved-ana", limit: 1 },
    { node: "saved-ana", limit: 1, skip: 1 },
  ],
  view: { pinned: ["saved-ana"], camera: { x: 0.5, y: 0.5, ratio: 2 } },
};

function explorer(results: object, adopt = vi.fn()): Explorer {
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
    adopt,
    restored: null,
    restore: vi.fn(),
    communities: vi.fn(),
    results,
  };
}

function host(change: Partial<ExplorationHost> = {}): ExplorationHost {
  return {
    orgId: "org",
    analysisId: "an1",
    title: "Around Ana",
    stored: STORED,
    mayWrite: true,
    mayShare: false,
    register: vi.fn(),
    ...change,
  };
}

const model = buildGraphModel([ANA], { nodeLimit: 100, caption: "" });

function setup(initial: { host: ExplorationHost; explorer: Explorer }) {
  const apply = vi.fn();
  const setCamera = vi.fn();
  const hook = renderHook(
    (props: { host: ExplorationHost; explorer: Explorer }) =>
      useExploration({
        host: props.host,
        explorer: props.explorer,
        timeRange: { from: 0, to: 3_600_000 },
        model,
        view: () => EMPTY_VIEW_STATE,
        apply,
        camera: () => ({ x: 0.1, y: 0.2, ratio: 3 }),
        setCamera,
      }),
    { initialProps: initial },
  );
  return { ...hook, apply, setCamera };
}

const found = () =>
  Promise.resolve({
    node: "found" as const,
    outcome: { result: { shape: "graph", graph: ORDER } } as never,
    total: 2,
  });

beforeEach(() => {
  step.mockReset();
});

describe("replaying a stored exploration", () => {
  it("runs the steps once per results, and again on new results", async () => {
    step.mockImplementation(found);
    const first = explorer({});
    const { rerender, result, setCamera } = setup({ host: host(), explorer: first });
    await waitFor(() => expect(result.current.replay?.running).toBe(false));
    expect(step).toHaveBeenCalledTimes(2);
    expect(first.adopt).toHaveBeenCalledTimes(2);
    expect(setCamera).toHaveBeenCalledWith({ x: 0.5, y: 0.5, ratio: 2 });
    // The same results: nothing runs again.
    rerender({ host: host(), explorer: { ...first } });
    expect(step).toHaveBeenCalledTimes(2);
    // New results (a new time range, the opened analysis's own results): the explorer started
    // over without steps, so they run again on them.
    const second = explorer({});
    rerender({ host: host(), explorer: second });
    await waitFor(() => expect(step).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(second.adopt).toHaveBeenCalledTimes(2));
  });

  it("drops the steps of results that went away while they ran", async () => {
    let answer: (value: Awaited<ReturnType<typeof found>>) => void = () => {};
    step.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    step.mockImplementation(found);
    const old = explorer({});
    const { rerender, result } = setup({ host: host(), explorer: old });
    await waitFor(() => expect(step).toHaveBeenCalledTimes(1));
    const fresh = explorer({});
    rerender({ host: host(), explorer: fresh });
    await act(async () => answer(await found()));
    await waitFor(() => expect(result.current.replay?.running).toBe(false));
    expect(old.adopt).not.toHaveBeenCalled();
    expect(fresh.adopt).toHaveBeenCalledTimes(2);
  });

  it("replays nothing just saved on this screen, until the results change", async () => {
    step.mockImplementation(found);
    const shown = explorer({});
    const { rerender } = setup({ host: host({ fresh: true }), explorer: shown });
    await act(async () => {});
    expect(step).not.toHaveBeenCalled();
    rerender({ host: host({ fresh: true }), explorer: explorer({}) });
    await waitFor(() => expect(step).toHaveBeenCalledTimes(2));
  });

  it("replays nothing of a copy just saved from the exploration on screen", async () => {
    step.mockImplementation(found);
    const shown = explorer({});
    const { rerender } = setup({ host: host(), explorer: shown });
    await waitFor(() => expect(shown.adopt).toHaveBeenCalledTimes(2));
    // "Speichern als…": the copy opens on the same results, its steps are on screen already.
    rerender({ host: host({ analysisId: "an2", fresh: true }), explorer: { ...shown } });
    await act(async () => {});
    expect(step).toHaveBeenCalledTimes(2);
    expect(shown.adopt).toHaveBeenCalledTimes(2);
    // New results start the copy's steps over.
    const next = explorer({});
    rerender({ host: host({ analysisId: "an2", fresh: true }), explorer: next });
    await waitFor(() => expect(next.adopt).toHaveBeenCalledTimes(2));
  });

  it("adds no step to results that changed before the answer came", async () => {
    let answer: (value: Awaited<ReturnType<typeof found>>) => void = () => {};
    step.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    step.mockImplementation(() => new Promise(() => {}));
    const old = explorer({});
    const { rerender } = setup({ host: host(), explorer: old });
    await waitFor(() => expect(step).toHaveBeenCalledTimes(1));
    // New results on screen, the old run not aborted (as between a render and its commit).
    const abort = vi.spyOn(AbortController.prototype, "abort").mockImplementation(() => {});
    rerender({ host: host(), explorer: explorer({}) });
    await act(async () => answer(await found()));
    abort.mockRestore();
    expect(old.adopt).not.toHaveBeenCalled();
  });

  it("stops at the first refusal and says why, without a retry", async () => {
    step.mockRejectedValue(new ApiError("forbidden", 403, "no"));
    const { result } = setup({ host: host(), explorer: explorer({}) });
    await waitFor(() => expect(result.current.replay?.running).toBe(false));
    expect(step).toHaveBeenCalledTimes(1);
    expect(result.current.replay?.blocked).toBe("rights");
    expect(result.current.replay?.troubles).toEqual([]);
  });

  it("keeps the steps whose node is missing when the failed ones are tried again", async () => {
    step
      .mockResolvedValueOnce({ node: "missing", outcome: null, total: null })
      .mockRejectedValueOnce(new Error("network"))
      .mockImplementation(found);
    const { result } = setup({ host: host(), explorer: explorer({}) });
    await waitFor(() => expect(result.current.replay?.troubles).toHaveLength(2));
    await waitFor(() => expect(result.current.replay?.running).toBe(false));
    act(() => result.current.retry());
    await waitFor(() => expect(step).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.replay?.running).toBe(false));
    expect(result.current.replay?.troubles).toEqual([{ index: 0, why: "missing" }]);
  });
});

/** Asks the panel's source while it renders, as a page must not, to show that it may. */
function Reader({ source }: { source: ExplorationSource }) {
  const captured = source.capture({ Customer: "name" });
  return <span>{captured.view.camera?.ratio}</span>;
}

describe("what saving reads", () => {
  it("may be asked while another component renders", () => {
    let source: ExplorationSource | null = null;
    const register = (next: ExplorationSource | null) => {
      source = next;
    };
    setup({
      host: host({ stored: undefined, analysisId: null, register }),
      explorer: explorer({}),
    });
    expect(source).not.toBeNull();
    const { container } = render(<Reader source={source as unknown as ExplorationSource} />);
    expect(container.textContent).toBe("3");
    expect((source as unknown as ExplorationSource).suggestions()[0]?.key).toBe("name");
  });
});
