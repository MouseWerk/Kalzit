import { useRef, useState } from "react";
import { EMPTY_TIME_BAR, type TimeBarSettings } from "./model";

export interface TimeBarPlace {
  /** The panel's own time bar (`options.timeBar`); undefined where it has none. */
  panel: TimeBarSettings | undefined;
  /** In the panel editor: writes the panel's time bar, saved with the dashboard for everyone. */
  editPanel: ((next: TimeBarSettings) => void) | undefined;
  /** In Explore: keeps the time bar with the analysis on screen, saved with it. */
  keepView: ((next: TimeBarSettings) => void) | undefined;
  /** Records a step of the view's history (canvas/history.ts). */
  record: ((label: string, undo: () => void, redo: () => void) => void) | undefined;
}

/**
 * The time bar's settings a graph view works with, kept where its filters are (decision 10): in
 * the panel editor the panel's own, for everyone; while viewing a dashboard the viewer's own once
 * they change something (kept in their view state), else the panel's; in Explore the view's,
 * which travel with the analysis. The range is not here: it is a filter (timebar/model.ts).
 */
export function useTimeBar({ panel, editPanel, keepView, record }: TimeBarPlace) {
  const [own, setOwn] = useState<TimeBarSettings | null>(null);
  const current =
    editPanel !== undefined ? (panel ?? EMPTY_TIME_BAR) : (own ?? panel ?? EMPTY_TIME_BAR);
  const latest = useRef(current);
  latest.current = current;
  const write = useRef<(next: TimeBarSettings) => void>(() => undefined);
  write.current = (next: TimeBarSettings) => {
    latest.current = next;
    if (editPanel !== undefined) {
      editPanel(next);
      return;
    }
    setOwn(next);
    keepView?.(next);
  };
  /** A change; with a label it is a step of the view's history. */
  function change(next: TimeBarSettings, step?: string) {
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
    bar: current,
    /** The viewer's own settings, null while the panel's apply. */
    own: editPanel !== undefined ? null : own,
    change,
    /** Takes the viewer's kept settings (null: back to the panel's); stable. */
    restore: setOwn,
    /** Back to the panel's settings; nothing when they apply. */
    toPanel() {
      if (editPanel !== undefined) return;
      setOwn(null);
    },
  };
}
