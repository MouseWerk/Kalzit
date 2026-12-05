import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Edge, TimeRange } from "../../../api/generated/shapes";
import type { ExplorationHost } from "../../host";
import type { GraphModel } from "../model";
import type { Explorer, ExplorerStep } from "../useExplorer";
import type { PanelViewState } from "../viewState";
import { runStoredStep } from "./api";
import {
  captureExploration,
  type Exploration,
  type ExplorationCamera,
  type NodeRef,
  readExploration,
  resolveNodes,
  stepNode,
  suggestKeys,
  viewStateOf,
} from "./model";

/** Why a stored step did not load when the exploration opened. */
export type StepTrouble = "missing" | "ambiguous" | "failed";

export interface ReplayState {
  /** Steps run so far, of `total`. */
  done: number;
  total: number;
  running: boolean;
  /** Steps that did not load, by index, with why. */
  troubles: { index: number; why: StepTrouble }[];
  /** Saved nodes not found again once all steps ran (frame 13). */
  missing: NodeRef[];
  /** Saved nodes several loaded nodes matched: none was taken. */
  ambiguous: NodeRef[];
}

export interface ExplorationState {
  /** The exploration that is open, or null. */
  stored: Exploration | null;
  replay: ReplayState | null;
  cancel: () => void;
  /** Runs the steps that did not load once more. */
  retry: () => void;
}

function edgeOf(model: GraphModel, id: string): Edge | undefined {
  const edge = model.edges.find((e) => e.id === id);
  if (edge === undefined) return undefined;
  const from = model.nodes[edge.source];
  const to = model.nodes[edge.target];
  if (from === undefined || to === undefined) return undefined;
  return { id: edge.id, type: edge.type, from: from.id, to: to.id, properties: edge.properties };
}

/**
 * A graph panel's exploration (board Graph084, frames 11 to 13): it hands what saving reads to
 * the page, and when a saved exploration opens it runs the stored steps one by one on the server
 * (with the rights of the person who opens it), adds each as an explorer step, and then puts the
 * view back by the nodes' keys. What is not found again is listed, never guessed.
 */
export function useExploration(input: {
  host: ExplorationHost | undefined;
  explorer: Explorer | null;
  timeRange: TimeRange;
  model: GraphModel;
  /** The view on screen, by the ids of the graph in view. */
  view: () => PanelViewState;
  /** Puts a view back (pins, places, hidden, selection). */
  apply: (state: PanelViewState) => void;
  /** Where the canvas's camera is now; null before the first draw. */
  camera: () => ExplorationCamera | null;
  /** Puts the camera back (zoom and section). */
  setCamera: (camera: ExplorationCamera) => void;
}): ExplorationState {
  const { host, explorer, timeRange, model } = input;
  const storedText = host?.stored === undefined ? "" : JSON.stringify(host.stored);
  const stored = useMemo(
    () => (storedText === "" ? null : readExploration(JSON.parse(storedText))),
    [storedText],
  );
  const analysisId = host?.analysisId ?? null;
  const [replay, setReplay] = useState<ReplayState | null>(null);
  // The view waits for the model that holds the steps' nodes.
  const [viewPending, setViewPending] = useState(false);
  const replayed = useRef<string | null>(null);
  const running = useRef<AbortController | null>(null);

  // What saving reads, from the model on screen at that moment.
  const capture = useEffectEvent((keys: Readonly<Record<string, string | null>>) =>
    captureExploration({
      datasourceId: explorer?.datasourceId ?? "",
      keys,
      steps: (explorer?.steps ?? []).map((step) => ({
        nodeId: step.nodeId,
        limit: step.settings.limit,
        skip: step.skipped,
        types: step.settings.types,
        direction: step.settings.direction,
      })),
      view: input.view(),
      camera: input.camera(),
      node: (id) => {
        const index = model.index.get(id);
        return index === undefined ? undefined : model.nodes[index];
      },
      edge: (id) => edgeOf(model, id),
      caption: (node) =>
        "caption" in node && typeof node.caption === "string" ? node.caption : node.id,
    }),
  );
  const suggestions = useEffectEvent((chosen?: Readonly<Record<string, string | null>>) =>
    suggestKeys(model.nodes, { ...(stored?.keys ?? {}), ...(chosen ?? {}) }),
  );
  const register = host?.register;
  useEffect(() => {
    if (register === undefined) return;
    register({ capture: (keys) => capture(keys), suggestions: (chosen) => suggestions(chosen) });
    return () => register(null);
  }, [register]);

  async function run(indexes: readonly number[], exploration: Exploration, id: string) {
    if (host === undefined || explorer === null) return;
    const controller = new AbortController();
    running.current?.abort();
    running.current = controller;
    const troubles: { index: number; why: StepTrouble }[] = [];
    setReplay((current) => ({
      done: 0,
      total: indexes.length,
      running: true,
      troubles: [],
      missing: current?.missing ?? [],
      ambiguous: current?.ambiguous ?? [],
    }));
    let done = 0;
    for (const index of indexes) {
      const step = exploration.steps[index];
      const ref = exploration.nodes.find((node) => node.id === step?.node);
      if (step === undefined || ref === undefined) continue;
      try {
        const answer = await runStoredStep(host.orgId, id, index, timeRange, controller.signal);
        if (controller.signal.aborted) return;
        const outcome = answer.outcome;
        if (answer.node === "missing" || answer.node === "ambiguous") {
          troubles.push({ index, why: answer.node });
        } else if (
          answer.node !== "found" ||
          outcome === null ||
          !("result" in outcome) ||
          outcome.result.shape !== "graph"
        ) {
          troubles.push({ index, why: "failed" });
        } else {
          const graph = outcome.result.graph;
          const node = stepNode(ref, exploration.keys, graph);
          const loaded: Omit<ExplorerStep, "id"> = {
            nodeId: node?.id ?? ref.id,
            caption: ref.caption ?? ref.id,
            graph,
            loaded: graph.nodes.filter((n) => n.id !== node?.id).length,
            skipped: step.skip ?? 0,
            total: answer.total,
            settings: {
              limit: step.limit,
              types: step.types ?? [],
              direction: step.direction ?? "both",
            },
          };
          explorer.adopt([loaded]);
        }
      } catch {
        if (controller.signal.aborted) return;
        troubles.push({ index, why: "failed" });
      }
      done += 1;
      const progress = done;
      setReplay((current) =>
        current === null ? null : { ...current, done: progress, troubles: [...troubles] },
      );
    }
    if (running.current === controller) running.current = null;
    setReplay((current) => (current === null ? null : { ...current, running: false }));
    setViewPending(true);
  }

  // Once the panel knows whether the source may be asked, the stored steps run, once per open.
  const start = useEffectEvent(() => {
    if (stored === null || analysisId === null || explorer === null) return;
    if (explorer.unavailable === "loading" || replayed.current === analysisId) return;
    replayed.current = analysisId;
    // Saved from this screen: its steps are already drawn, nothing to replay.
    if (explorer.steps.length > 0) return;
    if (stored.steps.length === 0) {
      setReplay({ done: 0, total: 0, running: false, troubles: [], missing: [], ambiguous: [] });
      setViewPending(true);
      return;
    }
    void run(
      stored.steps.map((_, i) => i),
      stored,
      analysisId,
    );
  });
  const unavailable = explorer?.unavailable;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `start` reads the rest when it runs
  useEffect(() => start(), [stored, analysisId, unavailable]);
  useEffect(() => () => running.current?.abort(), []);

  // After the steps: the view by the ids the saved nodes have now, and what is missing.
  const applyView = useEffectEvent(() => {
    if (stored === null) return;
    const found = resolveNodes(stored, model.nodes);
    const edges: Edge[] = model.edges.flatMap((e) => {
      const edge = edgeOf(model, e.id);
      return edge === undefined ? [] : [edge];
    });
    input.apply(viewStateOf(stored, found.ids, edges));
    if (stored.view.camera !== undefined) input.setCamera(stored.view.camera);
    setReplay((current) =>
      current === null ? null : { ...current, missing: found.missing, ambiguous: found.ambiguous },
    );
  });
  useEffect(() => {
    if (!viewPending) return;
    setViewPending(false);
    applyView();
  }, [viewPending]);

  return {
    stored,
    replay,
    cancel: () => {
      running.current?.abort();
      running.current = null;
      setReplay((current) => (current === null ? null : { ...current, running: false }));
      setViewPending(true);
    },
    retry: () => {
      if (stored === null || analysisId === null || replay === null) return;
      const indexes = replay.troubles.filter((t) => t.why === "failed").map((t) => t.index);
      if (indexes.length > 0) void run(indexes, stored, analysisId);
    },
  };
}
