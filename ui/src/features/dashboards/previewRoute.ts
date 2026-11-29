import { graphStepsByQuery } from "../../analysis/panel";
import { asSteps } from "../../analysis/steps";

/** The steps that run with the queries on the server (graph, trace, algorithm), as one key. */
export function serverStepsKey(steps: readonly unknown[]): string {
  return JSON.stringify([...graphStepsByQuery(asSteps(steps))]);
}

/**
 * Which route the panel editor's preview takes. The stored panel's route runs its stored queries
 * and the stored server steps; other queries or other server steps run as a draft on the free
 * route, which needs query rights on every source. Without them, changed server steps wait for
 * the save (`afterSave`) and the stored panel keeps showing.
 */
export function previewRoute(
  stored: { targets: unknown; stepsKey: string } | undefined,
  draft: { targets: unknown; steps: readonly unknown[] },
  mayRunDraft: boolean,
): { source: "stored" | "draft"; afterSave: boolean } {
  const targetsUnchanged =
    stored !== undefined && JSON.stringify(draft.targets) === JSON.stringify(stored.targets);
  const stepsUnchanged = stored !== undefined && serverStepsKey(draft.steps) === stored.stepsKey;
  const afterSave = targetsUnchanged && !stepsUnchanged && !mayRunDraft;
  return {
    source: targetsUnchanged && (stepsUnchanged || !mayRunDraft) ? "stored" : "draft",
    afterSave,
  };
}
