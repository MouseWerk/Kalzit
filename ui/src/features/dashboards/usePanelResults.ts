import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { graphStepsByQuery } from "../../analysis/panel";
import { asSteps, stepFrames } from "../../analysis/steps";
import type { TimeRange } from "../../api/generated/shapes";
import { dropOlderResults, RESULT_GC_MS } from "../../api/resultCache";
import { BUSY_RETRY } from "../../api/retry";
import { DISTRIBUTION_FRESH_MS } from "../../documents/distributionCache";
import type { DistributionAsk, DistributionSource } from "../../panels/types";
import { fetchDistribution, runQuery } from "../datasources/api";
import {
  heldOwnerOf,
  readGraphs,
  runPanelQueryStreamed,
  runQueryStreamed,
  STREAM_RETRY,
} from "../datasources/graphStream";
import { hasQuery, normalizeQuery } from "../datasources/queryKinds";
import { GRAPH_STREAM_PANELS } from "../datasources/reading";
import { useSourceKinds } from "../datasources/useSourceKinds";
import type { AdhocFilter } from "./adhoc";
import { fetchAnalysisDistribution, fetchPanelDistribution, runPanelQuery } from "./api";
import {
  filtersFor,
  holdOf,
  type PanelModel,
  panelUses,
  storedQueryVariables,
  type Target,
  targetSource,
  type VariableModel,
  type VariableValues,
  withTemplateInputs,
} from "./model";
import { queryLimits } from "./queryLimits";
import { panelQueries } from "./queryQueue";
import { outcomesOf, type TargetOutcome } from "./results";

export const PANEL_DATA_KEY = "panel-data";

export interface PanelQueryInput {
  orgId: string;
  dashboardId: string;
  panel: PanelModel;
  range: TimeRange;
  variables: VariableValues;
  /**
   * Query variables at "All" whose values are not there yet (`heldVariables`): a panel that
   * uses one does not run until they are, and shows why it waits (`holdOf`).
   */
  held?: Readonly<Record<string, string | null>> | undefined;
  /** The saved dashboard's variables, which decide what the panel route may be sent. */
  saved?: readonly VariableModel[];
  /**
   * `stored` runs the saved panel through the panel query route, as every viewer does. `draft`
   * runs the targets being edited through the free query route, which editors may use; the
   * stored panel may not exist yet or still hold the old queries.
   */
  source: "stored" | "draft";
  /** Bumped by "Refresh" so equal ranges run again. */
  run: number;
  /**
   * Bumped only by explicit refreshes (the Refresh button), not by auto refresh or live
   * results: field distributions ask the database again at once for these. Absent: `run`.
   */
  manual?: number;
  /** Set while the dashboard is live: the stored panel follows its results (usePanelLive). */
  live?: PanelLiveOptions | undefined;
}

export interface PanelLiveOptions {
  /** The dashboard's range ends now, so each run looks back from its own moment. */
  moving: boolean;
  /** How often polled sources run again, in ms; the server's default when unset. */
  refreshMs?: number | undefined;
  /** Paused by the person: nothing is followed, the panels keep their last results. */
  paused?: boolean | undefined;
}

/** This page's own name for its runs of dashboards (`?share=`), new with every page load. */
const PAGE_RUN = Math.random().toString(36).slice(2, 12);

/**
 * The outcomes of one panel's queries. Panels query in parallel through the shared limiter, and
 * a panel that unmounts cancels its query (TanStack Query aborts the signal it handed out).
 */
export function usePanelResults(input: PanelQueryInput) {
  const { orgId, dashboardId, panel, range, source } = input;
  const client = useQueryClient();
  // The Refresh button asks the data sources themselves: the run after `manual` changed passes
  // the server's query cache by (`refresh`). Opening, auto refresh and new ranges use it.
  const manual = input.manual;
  const lastManual = useRef(manual);
  const kindOf = useSourceKinds(orgId);
  const { variables, targets, refIds, queryKey, graphSteps, maxDataPoints, intervalMs } =
    panelRequest(input, kindOf);
  const waiting = holdOf(panelUses(panel), input.held) !== null;
  const streamed = GRAPH_STREAM_PANELS.has(panel.type);
  return useQuery<TargetOutcome[]>({
    queryKey,
    enabled: targets.length > 0 && !waiting,
    // Results belong to one time range; a newer range replaces them instead of serving them old.
    staleTime: Number.POSITIVE_INFINITY,
    // A refresh, a new range or new variables keep the panel's last answer on screen until the
    // new one is there, so charts, table sort, scroll and page survive. Only the same panel's
    // answer is kept (same organization, dashboard, panel and source): another panel's, or a
    // draft's for the stored panel, never stands in. A panel left without a query to run shows
    // that, not its last answer.
    placeholderData: (previous, previousQuery) =>
      targets.length > 0 &&
      samePanel(previousQuery?.queryKey, [orgId, dashboardId, panel.id, source])
        ? previous
        : undefined,
    // Every refresh makes a new answer of up to the response size limit: only the latest one
    // per panel stays (older ones are dropped when it arrives), and briefly once unshown.
    gcTime: RESULT_GC_MS,
    ...(streamed ? STREAM_RETRY : BUSY_RETRY),
    queryFn: ({ signal }): Promise<TargetOutcome[]> =>
      panelQueries.run(async () => {
        const refresh = manual !== lastManual.current;
        lastManual.current = manual;
        const common = {
          timeRange: range,
          variables,
          maxDataPoints,
          intervalMs,
          ...(refresh ? { refresh: true } : {}),
        };
        const free = {
          ...common,
          queries: targets.map((t) => ({
            refId: t.refId,
            datasourceId: t.datasourceId,
            query: t.query,
            ...(t.filters === undefined ? {} : { filters: t.filters }),
            // Graph steps run with their query, as the panel route runs the stored ones.
            ...(graphSteps.has(t.refId) ? { steps: graphSteps.get(t.refId) ?? [] } : {}),
          })),
        };
        // Graph panels read as a stream (board Graph087, D3): the reading card shows the counts
        // and stops the read, and a large result stays held on the server.
        const response = !streamed
          ? source === "stored"
            ? await runPanelQuery(orgId, dashboardId, panel.id, { ...common, cursors: {} }, signal)
            : await runQuery(orgId, free, signal)
          : await readGraphs(
              panelReadingKey(queryKey),
              // Held results live as long as this cache entry: each copy of a repeated panel has
              // its own (its variables are in the key); the View panel shares the grid's.
              heldOwnerOf(client, queryKey),
              orgId,
              (options) =>
                source === "stored"
                  ? runPanelQueryStreamed(
                      orgId,
                      dashboardId,
                      panel.id,
                      { ...common, cursors: {} },
                      // Panels with the same query and values share one held result per run.
                      { ...options, share: `${PAGE_RUN}:${input.run}` },
                    )
                  : runQueryStreamed(orgId, free, options),
              signal,
            );
        dropOlderResults(client, [PANEL_DATA_KEY, orgId, dashboardId, panel.id, source], queryKey);
        return outcomesOf(response, refIds);
      }, signal),
  });
}

/**
 * The key of a graph panel's read in the reading store (its card in the panel's body): the whole
 * query key, so copies of a repeated panel and other variables have cards of their own.
 */
export function panelReadingKey(queryKey: readonly unknown[]): string {
  return JSON.stringify(queryKey);
}

/** The reading key of a panel, as `usePanelResults` reads it. */
export function usePanelReadingKey(input: PanelQueryInput): string {
  const kindOf = useSourceKinds(input.orgId);
  return panelReadingKey(panelRequest(input, kindOf).queryKey);
}

/**
 * What one panel runs: the variables the route may be sent, the targets, their refIds and the
 * cache key of the answer. Live results (usePanelLive) land under the same key.
 */
export function panelRequest(
  input: PanelQueryInput,
  kindOf: (datasourceId: string) => string | undefined,
) {
  const { orgId, dashboardId, panel, range, source, run } = input;
  // A draft of a panel showing a search template binds its inputs here, as the server does for
  // the stored panel (`templateInputs`).
  const variables =
    source === "stored"
      ? storedQueryVariables(input.variables, input.saved ?? [])
      : withTemplateInputs(input.variables, panel.templateInputs, panel.templateParameters ?? []);
  // The panel route runs every stored target, empty ones included, and answers each refId; a
  // draft only sends the targets that can run.
  // Hidden targets run in neither case (the server leaves them out of the panel route too),
  // unless an enabled step reads them: the step needs their frame.
  const read = new Set(
    asSteps(panel.transformations).flatMap((s) => (s.disabled === true ? [] : stepFrames(s))),
  );
  const shown = panel.targets.filter((t) => t.hide !== true || read.has(t.refId));
  // A draft runs on the free route: a `$name` target on the source its data source variable
  // picks, with the ad hoc filters of that source, as the server does for the stored panel.
  const defined = input.saved ?? [];
  const targets: (Target & { filters?: AdhocFilter[] })[] =
    source === "stored"
      ? shown
      : shown
          .map((t) => ({
            ...t,
            datasourceId: targetSource(t.datasourceId, input.variables, defined),
          }))
          .filter((t) => t.datasourceId !== "" && hasQuery(t.query, kindOf(t.datasourceId)))
          .map((t) => {
            const filters = filtersFor(t.datasourceId, input.variables, defined);
            return {
              ...t,
              query: normalizeQuery(t.query, kindOf(t.datasourceId)),
              ...(filters.length > 0 ? { filters } : {}),
            };
          });
  const refIds = targets.map((t) => t.refId);
  // A draft sends its graph steps with the queries: another step is another request.
  const graphSteps = graphStepsByQuery(asSteps(panel.transformations));
  // The panel's query options decide the points and the interval; another value is another run.
  const { maxDataPoints, intervalMs } = queryLimits(panel, range);
  const queryKey = [
    PANEL_DATA_KEY,
    orgId,
    dashboardId,
    panel.id,
    source,
    range.from,
    range.to,
    variables,
    // The stored panel answers per shown query: hiding one (or the last) is another request.
    source === "draft" ? targets : refIds,
    source === "draft" ? [...graphSteps] : null,
    run,
    maxDataPoints,
    intervalMs,
    panel.cacheTimeout ?? null,
  ] as const;
  return { variables, targets, refIds, queryKey, graphSteps, maxDataPoints, intervalMs };
}

/** The field distribution of a panel target `refId` over its whole result. */
export type TargetDistribution = DistributionSource<string>;

/**
 * The time window as asked: a window that ends within the last minutes is a relative one (`now`)
 * and is known by its length, so the moments an auto refresh resolves it to keep one identity;
 * any other window by its ends.
 */
export function windowIdentity(range: TimeRange, now = Date.now()): string {
  return range.to > now - DISTRIBUTION_FRESH_MS
    ? `last:${range.to - range.from}`
    : `${range.from}:${range.to}`;
}

/**
 * Which route answers a stored panel's distributions and later pages: the dashboard's panel
 * route, or a saved analysis's own (`analysisId`; an analysis shown alone has no dashboard, and
 * no variables).
 */
export type DistributionRoute = { kind: "panel" } | { kind: "analysis"; analysisId: string };

/**
 * Asks for field distributions the way the panel's queries run: a stored panel through the panel
 * route (all a viewer may) or, for a saved analysis, the analysis route; a draft through the free
 * route with the target being edited. `manual` counts explicit refreshes (the Refresh button, a
 * run in the editor).
 */
export function panelDistribution(
  input: Omit<PanelQueryInput, "run"> & { manual: number; route?: DistributionRoute },
  kindOf: (datasourceId: string) => string | undefined,
): TargetDistribution {
  const { orgId, dashboardId, panel, range, source } = input;
  const route = input.route ?? { kind: "panel" };
  // A draft of a panel showing a search template binds its inputs here, as the server does for
  // the stored panel (`templateInputs`).
  const variables =
    source === "stored"
      ? storedQueryVariables(input.variables, input.saved ?? [])
      : withTemplateInputs(input.variables, panel.templateInputs, panel.templateParameters ?? []);
  const identity = JSON.stringify([
    orgId,
    route.kind === "analysis" ? `analysis:${route.analysisId}` : dashboardId,
    panel.id,
    source,
    panel.targets,
    variables,
    windowIdentity(range),
  ]);
  return { identity, manual: input.manual, run: runPanelDistribution };

  function runPanelDistribution(refId: string, ask: DistributionAsk, signal: AbortSignal) {
    const common = {
      timeRange: range,
      intervalMs: queryLimits(panel, range).intervalMs,
      variables,
      ...ask,
    };
    if (source === "stored" && route.kind === "analysis") {
      // An analysis has no variables; sending any is refused.
      const body = { refId, ...common, variables: {} };
      return fetchAnalysisDistribution(orgId, route.analysisId, body, signal);
    }
    if (source === "stored") {
      return fetchPanelDistribution(orgId, dashboardId, panel.id, { refId, ...common }, signal);
    }
    const target = panel.targets.find((t) => t.refId === refId);
    if (target === undefined) {
      return Promise.reject(new Error(`no query ${refId}`));
    }
    // A `$name` target asks the source its data source variable picks. Ad hoc filters do not
    // reach the free distribution route yet (the server takes none there).
    const datasourceId = targetSource(target.datasourceId, input.variables, input.saved ?? []);
    const query = normalizeQuery(target.query, kindOf(datasourceId));
    return fetchDistribution(orgId, { datasourceId, query, ...common }, signal);
  }
}

/** Whether a panel query key (`PANEL_DATA_KEY` first) is of the panel `[orgId, dashboardId, panelId, source]`. */
function samePanel(key: readonly unknown[] | undefined, panel: readonly string[]): boolean {
  return key !== undefined && panel.every((part, i) => key[i + 1] === part);
}

/**
 * Whether the panel waits for its first answer. A refetch with an answer on screen is not a
 * load: the panel keeps drawing it and only marks itself busy.
 */
export function firstLoad(results: UseQueryResult<TargetOutcome[]>): boolean {
  return results.isPending && results.fetchStatus !== "idle";
}
