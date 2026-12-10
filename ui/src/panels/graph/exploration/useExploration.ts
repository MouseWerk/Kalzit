import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isApiError } from "../../../api/client";
import type { Edge, TimeRange } from "../../../api/generated/shapes";
import type { ExplorationHost, ShownExploration } from "../../host";
import type { GraphModel } from "../model";
import type { Explorer, ExplorerStep } from "../useExplorer";
import type { PanelViewState, SavedHeld } from "../viewState";
import { runStoredStep } from "./api";
import {
  captureExploration,
  type Exploration,
  type ExplorationCamera,
  heldOfExploration,
  type NodeRef,
  readExploration,
  resolveNodes,
  stepNode,
  suggestKeys,
  viewStateOf,
} from "./model";

/** Why a stored step did not load when the exploration opened. */
export type StepTrouble = "missing" | "ambiguous" | "failed";

/**
 * Why no stored step can run at all: the exploration or its source is gone, or the person may no
 * longer read it. Shown once, without a retry.
 */
export type ReplayBlocked = "gone" | "rights";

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
  /** Set when the server refused the steps: nothing more is asked. */
  blocked: ReplayBlocked | null;
}

export interface ExplorationState {
  /** The exploration that is open, or null. */
  stored: Exploration | null;
  replay: ReplayState | null;
  cancel: () => void;
  /** Runs the steps that failed once more; the ones whose node is missing stay listed. */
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

/** What a refusal of the step route means for the whole replay, or null for a single failure. */
function blockedBy(error: unknown): ReplayBlocked | null {
  if (!isApiError(error)) return null;
  if (error.status === 404) return "gone";
  if (error.status === 403 || error.status === 401) return "rights";
  return null;
}

/**
 * A graph panel's exploration (board Graph084, frames 11 to 13): it hands what saving reads to
 * the page, and when a saved exploration opens it runs the stored steps one by one on the server
 * (with the rights of the person who opens it), adds each as an explorer step, and then puts the
 * view back by the nodes' keys. What is not found again is listed, never guessed.
 *
 * The replay belongs to the results it expanded: when the panel's results change (another run, a
 * new time range, the opened analysis's own results arriving), the explorer starts over without
 * steps and the stored steps run again on the new results.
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
  /**
   * An exploration as a public page shows it (frame 15): its view, by the ids of the answer
   * drawn, put back once the nodes are there. No steps run.
   */
  shown?: ShownExploration | undefined;
  /** The source of the panel's results, for a view without the explorer (a held result). */
  datasourceId?: string | undefined;
  /**
   * Puts a held result's stored state back (board Graph087, frame 16): its levels and groups,
   * and its pulled-out nodes found by their key values. No steps run on a held result.
   */
  restoreHeld?:
    | ((saved: SavedHeld, keys: { label: string; key: string; value: unknown }[]) => void)
    | undefined;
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
  // Which analysis was replayed on which results.
  const replayed = useRef<{ id: string; results: object } | null>(null);
  const running = useRef<AbortController | null>(null);

  // What saving reads, from the model on screen when the page asks: kept in a ref that follows
  // every render, so the page may ask from its handlers (never during its render).
  const latest = useRef({ input, stored, model });
  useLayoutEffect(() => {
    latest.current = { input, stored, model };
  });
  const register = host?.register;
  useEffect(() => {
    if (register === undefined) return;
    register({
      capture: (keys) => {
        const { input: now, model: shown } = latest.current;
        return captureExploration({
          datasourceId: now.explorer?.datasourceId ?? now.datasourceId ?? "",
          keys,
          steps: (now.explorer?.steps ?? []).map((step) => ({
            nodeId: step.nodeId,
            limit: step.settings.limit,
            skip: step.skipped,
            types: step.settings.types,
            direction: step.settings.direction,
          })),
          view: now.view(),
          camera: now.camera(),
          node: (id) => {
            const index = shown.index.get(id);
            return index === undefined ? undefined : shown.nodes[index];
          },
          edge: (id) => edgeOf(shown, id),
          caption: (node) =>
            "caption" in node && typeof node.caption === "string" ? node.caption : node.id,
        });
      },
      suggestions: (chosen) => {
        const { stored: open, model: shown } = latest.current;
        return suggestKeys(shown.nodes, { ...(open?.keys ?? {}), ...(chosen ?? {}) });
      },
    });
    return () => register(null);
  }, [register]);

  async function run(
    indexes: readonly number[],
    exploration: Exploration,
    id: string,
    kept: readonly { index: number; why: StepTrouble }[],
  ) {
    if (host === undefined || explorer === null) return;
    const controller = new AbortController();
    running.current?.abort();
    running.current = controller;
    // The results these steps expand: the explorer adds nothing to other results, also between
    // their render and their commit, before the abort comes.
    const base = explorer.results;
    const troubles: { index: number; why: StepTrouble }[] = [...kept];
    setReplay((current) => ({
      done: 0,
      total: indexes.length,
      running: true,
      troubles: [...kept],
      missing: current?.missing ?? [],
      ambiguous: current?.ambiguous ?? [],
      blocked: null,
    }));
    let done = 0;
    let blocked: ReplayBlocked | null = null;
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
          explorer.adopt([loaded], base);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        // The exploration or its source is gone, or the right to read it: the next steps would
        // be refused the same, so none is asked and nothing offers to try again.
        blocked = blockedBy(error);
        if (blocked !== null) break;
        troubles.push({ index, why: "failed" });
      }
      done += 1;
      const progress = done;
      setReplay((current) =>
        current === null ? null : { ...current, done: progress, troubles: [...troubles] },
      );
    }
    if (running.current === controller) running.current = null;
    const refused = blocked;
    setReplay((current) =>
      current === null
        ? null
        : refused === null
          ? { ...current, running: false }
          : { ...current, running: false, troubles: [], blocked: refused },
    );
    setViewPending(true);
  }

  // Once the panel knows whether the source may be asked, the stored steps run: once per opened
  // analysis and results. What was just saved on this screen is drawn already.
  const results = explorer?.results;
  const start = useEffectEvent(() => {
    const restoreHeld = input.restoreHeld;
    if (stored !== null && analysisId !== null && explorer === null && restoreHeld !== undefined) {
      // A held result: no steps, its state goes back once per opened analysis.
      if (replayed.current?.id === analysisId || host?.fresh === true) return;
      replayed.current = { id: analysisId, results: stored };
      const held = heldOfExploration(stored);
      if (held !== null) restoreHeld(held.saved, held.keys);
      if (stored.view.camera !== undefined) input.setCamera(stored.view.camera);
      return;
    }
    if (stored === null || analysisId === null || explorer === null || results === undefined) {
      return;
    }
    if (explorer.unavailable === "loading") return;
    const last = replayed.current;
    if (last !== null && last.id === analysisId && last.results === results) return;
    // Just saved here (also as a copy of the exploration open before): its steps are on screen
    // on these results already, and running them again would add each step a second time.
    if (host?.fresh === true && (last === null || last.results === results)) {
      replayed.current = { id: analysisId, results };
      return;
    }
    replayed.current = { id: analysisId, results };
    if (stored.steps.length === 0) {
      setReplay({
        done: 0,
        total: 0,
        running: false,
        troubles: [],
        missing: [],
        ambiguous: [],
        blocked: null,
      });
      setViewPending(true);
      return;
    }
    void run(
      stored.steps.map((_, i) => i),
      stored,
      analysisId,
      [],
    );
  });
  const unavailable = explorer?.unavailable;
  const restoresHeld = input.restoreHeld !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `start` reads the rest when it runs
  useEffect(() => start(), [stored, analysisId, unavailable, results, restoresHeld]);
  // Steps of other results must not be added to these.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `results` stands for the results
  useEffect(() => () => running.current?.abort(), [results]);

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

  // A public page's view: by the ids of the answer it came with, once its nodes are drawn.
  const shownRaw = input.shown?.view;
  const shownView = useMemo(
    () =>
      shownRaw === undefined
        ? undefined
        : (readExploration({ datasourceId: "", keys: {}, nodes: [], steps: [], view: shownRaw })
            ?.view ?? {}),
    [shownRaw],
  );
  const shownApplied = useRef<object | null>(null);
  const applyShown = useEffectEvent(() => {
    if (shownView === undefined || shownApplied.current === shownView) return;
    if (model.nodes.length === 0) return;
    shownApplied.current = shownView;
    const ids = new Map(model.nodes.map((node) => [node.id, node.id]));
    const edges: Edge[] = model.edges.flatMap((e) => {
      const edge = edgeOf(model, e.id);
      return edge === undefined ? [] : [edge];
    });
    const open: Exploration = { datasourceId: "", keys: {}, nodes: [], steps: [], view: shownView };
    input.apply(viewStateOf(open, ids, edges));
    if (shownView.camera !== undefined) input.setCamera(shownView.camera);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `applyShown` reads the rest when it runs
  useEffect(() => applyShown(), [shownView, model]);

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
      const kept = replay.troubles.filter((t) => t.why !== "failed");
      if (indexes.length > 0) void run(indexes, stored, analysisId, kept);
    },
  };
}
