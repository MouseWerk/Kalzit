import { graphStepsByQuery } from "../../analysis/panel";
import { asSteps, runsWithQuery } from "../../analysis/steps";
import type { Permission } from "../../api/generated/shapes";
import { type DatasourceAccess, sourceAccess } from "../datasources/api";
import { targetSource, type VariableModel, type VariableValues } from "./model";

/** The steps that run with the queries on the server (graph, trace, algorithm), as one key. */
export function serverStepsKey(steps: readonly unknown[]): string {
  return JSON.stringify([...graphStepsByQuery(asSteps(steps))]);
}

/**
 * A search template's inputs as a key that does not depend on the order they were set in: the
 * entries sorted by name.
 */
export function inputsKey(inputs: unknown): string {
  if (inputs === null || typeof inputs !== "object") return "null";
  const entries = Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.length === 0 ? "null" : JSON.stringify(entries);
}

/** The stored panel's side of the comparison, computed once per stored panel. */
export interface StoredSide {
  targetsKey: string;
  stepsKey: string;
  steps: readonly unknown[];
  /** A linked search template's inputs (`templateInputs`). */
  inputsKey: string;
}

export function storedSide(
  stored:
    | { targets: unknown; transformations?: readonly unknown[]; templateInputs?: unknown }
    | undefined,
): StoredSide | undefined {
  if (stored === undefined) return undefined;
  const steps = stored.transformations ?? [];
  return {
    targetsKey: JSON.stringify(stored.targets),
    stepsKey: serverStepsKey(steps),
    steps,
    inputsKey: inputsKey(stored.templateInputs),
  };
}

/**
 * Whether the person may run the panel's queries on the free route: query rights (the role or a
 * grant) on the source of every query, a `$name` source resolved to the one its variable picks.
 * `null` while the sources are still loading: undecided.
 */
export function mayRunDraft(
  targets: readonly { datasourceId: string }[],
  sources: readonly { id: string; access?: DatasourceAccess | undefined }[] | undefined,
  permissions: { has: (permission: Permission) => boolean },
  variables: { values: VariableValues; saved: readonly VariableModel[] } = {
    values: {},
    saved: [],
  },
): boolean | null {
  if (sources === undefined) return null;
  return targets.every((target) => {
    const id = targetSource(target.datasourceId, variables.values, variables.saved);
    const source = sources.find((s) => s.id === id);
    return source === undefined
      ? permissions.has("datasources:query")
      : sourceAccess(source.access, permissions).query;
  });
}

export interface PreviewRoute {
  source: "stored" | "draft";
  /** Changed or new server steps wait for the save (no query rights for a draft). */
  afterSave: boolean;
  /**
   * The server steps whose stored answer is not theirs any more: from the first step that
   * differs from the stored one at its place on. They wait until the panel is saved.
   */
  stale: ReadonlySet<string>;
  /** Of what waits for the save: other template inputs than the stored ones. */
  inputsAfterSave?: boolean;
  /** Of what waits for the save: changed or new server steps. */
  stepsAfterSave?: boolean;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Which route the panel editor's preview takes. The stored panel's route runs its stored queries
 * and the stored server steps; other queries or other server steps run as a draft on the free
 * route, which needs query rights on every source. Without them the stored panel keeps showing,
 * its server answers count only up to the first changed step, and the rest wait for the save.
 * Other inputs of a linked search template ask other questions: they run as a draft, or without
 * the rights wait for the save the same way.
 */
export function previewRoute(
  stored: StoredSide | undefined,
  draft: { targets: unknown; steps: readonly unknown[]; inputs?: unknown },
  mayDraft: boolean | null,
): PreviewRoute {
  if (stored === undefined) return { source: "draft", afterSave: false, stale: NONE };
  const targetsUnchanged = JSON.stringify(draft.targets) === stored.targetsKey;
  if (!targetsUnchanged) return { source: "draft", afterSave: false, stale: NONE };
  const inputsUnchanged = inputsKey(draft.inputs) === stored.inputsKey;
  const stepsUnchanged = serverStepsKey(draft.steps) === stored.stepsKey;
  if (inputsUnchanged && stepsUnchanged) {
    return { source: "stored", afterSave: false, stale: NONE };
  }
  if (mayDraft === true) return { source: "draft", afterSave: false, stale: NONE };
  if (mayDraft === null) return { source: "stored", afterSave: false, stale: NONE };
  return {
    source: "stored",
    afterSave: true,
    stale: staleServerSteps(stored.steps, draft.steps),
    inputsAfterSave: !inputsUnchanged,
    stepsAfterSave: !stepsUnchanged,
  };
}

/**
 * The ids of the server steps of `draft` from the first step that differs from `stored` on, any
 * step counted (a changed table step before a server step makes it wait too). A removed or
 * disabled last stored step leaves nothing here, yet its effect stays in the stored answer and
 * shapes the preview until the panel is saved; the editor's note says so.
 */
export function staleServerSteps(
  stored: readonly unknown[],
  draft: readonly unknown[],
): ReadonlySet<string> {
  const before = asSteps(stored);
  const after = asSteps(draft);
  let first = 0;
  while (
    first < after.length &&
    first < before.length &&
    JSON.stringify(after[first]) === JSON.stringify(before[first])
  ) {
    first += 1;
  }
  return new Set(
    after
      .slice(first)
      .filter((step) => runsWithQuery(step))
      .map((step) => step.id),
  );
}
