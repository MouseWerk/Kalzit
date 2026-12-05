import type { Analysis } from "./api";

/*
 * What tells saved analyses apart, kept out of ./api, which the first page load carries (the
 * command palette and the dashboards read it): only the pages that show the kind need this.
 */

/** A plain analysis, a search template (it asks for inputs) or an exploration. */
export type AnalysisKind = "analysis" | "template" | "exploration";

export function analysisKind(analysis: Analysis): AnalysisKind {
  if (analysis.exploration !== null) return "exploration";
  return analysis.parameters.length > 0 ? "template" : "analysis";
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/** What an exploration holds, as the list shows it; null for other analyses. */
export function explorationCounts(
  analysis: Analysis,
): { nodes: number; steps: number; notes: number } | null {
  const held = analysis.exploration;
  if (held === null) return null;
  return { nodes: count(held.nodes), steps: count(held.steps), notes: count(held.notes) };
}
