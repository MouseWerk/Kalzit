import type { ExplorationSource } from "../../panels/host";

/*
 * What the save dialog shows of an exploration (board Graph084, frames 11 and 13). The page
 * captures it from the graph panel when the dialog opens and when a key changes, in its handlers:
 * never while it renders.
 */

export type CapturedExploration = ReturnType<ExplorationSource["capture"]>;

export interface ExplorationDraft {
  /** The key per label it is saved with. */
  keys: Record<string, string | null>;
  captured: CapturedExploration;
  suggestions: ReturnType<ExplorationSource["suggestions"]>;
}

/**
 * The draft of the exploration on screen with `chosen` keys: the suggestions settle each label's
 * key (a chosen one while it stays unique, else the best suggestion), then the exploration is
 * captured with them.
 */
export function draftOf(
  source: ExplorationSource,
  chosen: Readonly<Record<string, string | null>>,
): ExplorationDraft {
  const suggestions = source.suggestions(chosen);
  const keys = { ...chosen, ...Object.fromEntries(suggestions.map((s) => [s.label, s.key])) };
  return { keys, captured: source.capture(keys), suggestions };
}

/** What the dialog's summary counts of a draft. */
export function draftCounts(draft: ExplorationDraft) {
  const view = draft.captured.view;
  return {
    steps: draft.captured.steps.length,
    nodes: draft.captured.nodes.length,
    pinned: view.pinned?.length ?? 0,
    selected: view.selected?.length ?? 0,
    hidden: view.hidden?.length ?? 0,
  };
}
