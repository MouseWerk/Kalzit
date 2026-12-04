import { useContext } from "react";
import { NO_INTERPLAY, type PanelInterplay, type Selection } from "./model";
import {
  PanelPartContext,
  useClearedFromOutside,
  useInterplayStore,
  useSharedSelection,
} from "./store";

/** What a selection passes on, before the store adds where it comes from. */
export type GivenSelection = Omit<Selection, "source" | "title">;

export interface PanelInterplayState {
  settings: PanelInterplay;
  /** The keys the dashboard knows: fields and properties named like them carry them. */
  keys: ReadonlySet<string>;
  /** Passes this panel's selection on; null when the panel does not give. */
  give: ((selection: GivenSelection | null) => void) | null;
  /** Another panel's selection, when this one takes it. */
  taken: Selection | null;
  /** Lifts the shared selection. */
  clear: () => void;
}

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * A panel's view of the dashboard's interplay. `onCleared` runs when the selection this panel
 * gave is lifted from outside (the chip's cross), so its own selection goes with it.
 */
export function useInterplay(onCleared: () => void = () => undefined): PanelInterplayState {
  const own = useContext(PanelPartContext);
  const store = useInterplayStore();
  const shared = useSharedSelection();
  const part = store === null || own === null ? undefined : own;
  useClearedFromOutside(part?.source ?? "", onCleared);
  if (part === undefined || store === null) {
    return { settings: NO_INTERPLAY, keys: NO_KEYS, give: null, taken: null, clear: () => {} };
  }
  const { settings, source, title } = part;
  return {
    settings,
    keys: store.keys,
    give: settings.give
      ? (selection) =>
          store.give(source, selection === null ? null : { ...selection, source, title })
      : null,
    taken: settings.take && shared !== null && shared.source !== source ? shared : null,
    clear: () => store.clear(),
  };
}
