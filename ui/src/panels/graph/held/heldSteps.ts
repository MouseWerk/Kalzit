import type { GroupLevel } from "../../../features/datasources/heldResults";
import {
  DEGREE_PROPERTY,
  type GraphFilter,
  type GraphFilterSet,
  LABEL_PROPERTY,
  TYPE_PROPERTY,
} from "../filters/model";

/**
 * What a held result's view turns into on the server and in the query (board Graph087, frames 2,
 * 5 and 13). Filters and the time bar on a held result are worked out on the server, which reads
 * every filter of the bar except lifetimes and values read as times. "Als Schritt übernehmen"
 * makes the grouping or the filters a visible step of the query, only where the step does
 * exactly what the view does; otherwise it says why not.
 */

/** A filter the server cannot work out on a held result (a lifetime or a read format). */
export function unsupported(filter: GraphFilter): boolean {
  return (
    filter.condition.kind === "time" &&
    (filter.condition.until !== undefined || filter.condition.format !== undefined)
  );
}

/** The filters the server works out, and how many of the set it leaves aside. */
export function heldFilters(set: GraphFilterSet): { set: GraphFilterSet; aside: number } {
  const filters = set.filters.filter((f) => !unsupported(f));
  return { set: { mode: set.mode, filters }, aside: set.filters.length - filters.length };
}

/** Why a level or a filter does not become a step. */
export type NotAStep =
  /** Number classes: the step merges by equal values, not by classes. */
  | "numberClasses"
  /** Periods: the step has no year, quarter or month. */
  | "timeUnit"
  /** The filter keeps elements without a value, or reads several values, or edges. */
  | "filterShape";

export type StepsOf = { steps: Record<string, unknown>[] } | { refused: NotAStep };

/** The property a community or component step writes, and the merge reads. */
export const COMMUNITY_PROPERTY = "community";
export const COMPONENT_PROPERTY = "component";

/**
 * The first level as steps of the query `frame`: "Knoten zusammenfassen" by label or by a
 * property, after a communities step for a community or component level. The levels below it
 * stay a view (a step merges once).
 */
export function levelSteps(level: GroupLevel, numeric: boolean, frame: string): StepsOf {
  switch (level.by) {
    case "label":
      return { steps: [{ type: "mergeNodes", frame, by: "label" }] };
    case "property":
      if (level.unit !== undefined) return { refused: "timeUnit" };
      if (numeric) return { refused: "numberClasses" };
      return { steps: [{ type: "mergeNodes", frame, by: "property", property: level.key }] };
    case "community":
    case "component": {
      const name = level.by === "community" ? COMMUNITY_PROPERTY : COMPONENT_PROPERTY;
      const algorithm =
        level.by === "community" ? (level.algorithm ?? "louvain") : "weaklyConnected";
      return {
        steps: [
          { type: "communities", frame, algorithm, name },
          { type: "mergeNodes", frame, by: "property", property: name },
        ],
      };
    }
  }
}

/**
 * The filters as "Teilgraph filtern" steps, each only where it is the same: labels picked under
 * the label of all nodes, a range or a single value of a node property that leaves out nodes
 * without one. Anything else is said, not turned into something that filters differently.
 * Dimming filters leave every node on the canvas, a step would remove them: then nothing is
 * taken over and `dimmed` says why.
 */
export function filterSteps(
  set: GraphFilterSet,
  frame: string,
): { steps: Record<string, unknown>[]; refused: GraphFilter[]; dimmed: boolean } {
  if (set.mode === "dim") {
    return { steps: [], refused: [...set.filters], dimmed: true };
  }
  const steps: Record<string, unknown>[] = [];
  const refused: GraphFilter[] = [];
  for (const filter of set.filters) {
    const made = filterStep(filter, frame);
    if (made === null) refused.push(filter);
    else steps.push(...made);
  }
  return { steps, refused, dimmed: false };
}

function filterStep(filter: GraphFilter, frame: string): Record<string, unknown>[] | null {
  const { target, property, condition } = filter;
  // A filter of one label's nodes lets the other labels pass; a step with labels keeps only
  // them. Edges, types and degrees have no step of the same kind.
  if (
    target.kind !== "node" ||
    target.label !== undefined ||
    property === TYPE_PROPERTY ||
    property === DEGREE_PROPERTY
  ) {
    return null;
  }
  if (property === LABEL_PROPERTY) {
    if (condition.kind !== "values" || condition.values.length === 0) return null;
    return [{ type: "filterGraph", frame, labels: condition.values }];
  }
  // A step leaves out nodes without the property; a filter that keeps them is not the same.
  if (filter.keepMissing) return null;
  const by = (op: string, value: unknown) => ({
    type: "filterGraph",
    frame,
    property: { key: property, op, value },
  });
  if (condition.kind === "values") {
    return condition.values.length === 1 ? [by("eq", condition.values[0])] : null;
  }
  const low = condition.kind === "range" ? condition.min : condition.from;
  const high = condition.kind === "range" ? condition.max : condition.to;
  // Times are compared as the step reads them: numbers of Unix milliseconds only for ranges.
  if (condition.kind === "time") return null;
  const steps = [
    ...(low === undefined ? [] : [by("gte", low)]),
    ...(high === undefined ? [] : [by("lte", high)]),
  ];
  return steps.length === 0 ? null : steps;
}
