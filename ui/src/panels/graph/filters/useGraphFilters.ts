import { useEffect, useRef, useState } from "react";
import { isRecord } from "../../../api/client";
import { orgPath, send } from "../../../features/datasources/api";
import { DEFAULT_MAX_TIME_BINS, DEFAULT_MIN_PLAY_STEP_MS } from "../timebar/model";
import {
  DEFAULT_LIMITS,
  EMPTY_FILTERS,
  type FilterLimits,
  type GraphFilterSet,
  MAX_FILTERS_CEILING,
  MAX_VALUES_CEILING,
} from "./model";

/** The filter bar's limits and the time bar's: the most bars and the fastest playback step. */
export interface GraphLimits extends FilterLimits {
  maxTimeBins: number;
  minPlayStepMs: number;
  /** The longest note on an exploration (`graph.max_note_chars`). */
  maxNoteChars: number;
}

export const DEFAULT_GRAPH_LIMITS: GraphLimits = {
  ...DEFAULT_LIMITS,
  maxTimeBins: DEFAULT_MAX_TIME_BINS,
  minPlayStepMs: DEFAULT_MIN_PLAY_STEP_MS,
  maxNoteChars: 2000,
};

/**
 * The limits of the filter bar and the time bar in effect for the organization
 * (`GET /orgs/{orgId}/graph/limits`, every member may read them). The defaults until they are
 * read, and where there is no organization (a public link): the server checks what is kept
 * either way.
 */
export function useFilterLimits(orgId: string | undefined): GraphLimits {
  const [limits, setLimits] = useState<GraphLimits>(DEFAULT_GRAPH_LIMITS);
  useEffect(() => {
    if (orgId === undefined) return;
    const controller = new AbortController();
    send("GET", orgPath(orgId, "graph", "limits"), undefined, controller.signal).then(
      (body) => {
        if (!isRecord(body)) return;
        const count = (value: unknown, ceiling: number, fallback: number) =>
          typeof value === "number" && Number.isInteger(value) && value >= 1
            ? Math.min(value, ceiling)
            : fallback;
        setLimits({
          maxFilters: count(body.maxFilters, MAX_FILTERS_CEILING, DEFAULT_LIMITS.maxFilters),
          maxFilterValues: count(
            body.maxFilterValues,
            MAX_VALUES_CEILING,
            DEFAULT_LIMITS.maxFilterValues,
          ),
          maxTimeBins: count(body.maxTimeBins, 5_000, DEFAULT_MAX_TIME_BINS),
          minPlayStepMs: count(body.minPlayStepMs, 1_000, DEFAULT_MIN_PLAY_STEP_MS),
          maxNoteChars: count(body.maxNoteChars, 100_000, DEFAULT_GRAPH_LIMITS.maxNoteChars),
        });
      },
      // Unreadable (an older server, a lost connection): the defaults stay; filtering goes on.
      () => undefined,
    );
    return () => controller.abort();
  }, [orgId]);
  return limits;
}

export interface FilterPlace {
  /** The panel's own filters (`options.filters`); undefined where it has none. */
  panel: GraphFilterSet | undefined;
  /** In the panel editor: writes the panel's filters, saved with the dashboard for everyone. */
  editPanel: ((next: GraphFilterSet) => void) | undefined;
  /** In Explore: keeps the filters with the analysis on screen, saved with it. */
  keepView: ((next: GraphFilterSet) => void) | undefined;
  /** Records a step of the view's history (canvas/history.ts). */
  record: ((label: string, undo: () => void, redo: () => void) => void) | undefined;
}

/**
 * The filters a graph view works with (decision 10): in the panel editor the panel's own, for
 * everyone; while viewing a dashboard the viewer's own once they change something (kept in their
 * view state, `own`), else the panel's; in Explore the view's, which travel with the analysis.
 */
export function useGraphFilters({ panel, editPanel, keepView, record }: FilterPlace) {
  const [own, setOwn] = useState<GraphFilterSet | null>(null);
  const current =
    editPanel !== undefined ? (panel ?? EMPTY_FILTERS) : (own ?? panel ?? EMPTY_FILTERS);
  // The newest set and the way to write one, for history steps that run long after.
  const latest = useRef(current);
  latest.current = current;
  const write = useRef<(next: GraphFilterSet) => void>(() => undefined);
  write.current = (next: GraphFilterSet) => {
    latest.current = next;
    if (editPanel !== undefined) {
      editPanel(next);
      return;
    }
    setOwn(next);
    keepView?.(next);
  };
  /** A change; with a label it is a step of the view's history (adding, removing, the mode). */
  function change(next: GraphFilterSet, step?: string) {
    const before = latest.current;
    if (before === next) return;
    write.current(next);
    if (step !== undefined) {
      record?.(
        step,
        () => write.current(before),
        () => write.current(next),
      );
    }
  }
  return {
    set: current,
    /** The viewer's own filters, null while the panel's apply. */
    own: editPanel !== undefined ? null : own,
    change,
    /** Takes the viewer's kept filters (null: back to the panel's); stable. */
    restore: setOwn,
    /** Back to the panel's filters, a step of the view's history; nothing when they apply. */
    toPanel(step: string) {
      const before = own;
      if (editPanel !== undefined || before === null) return;
      setOwn(null);
      record?.(
        step,
        () => setOwn(before),
        () => setOwn(null),
      );
    },
  };
}
