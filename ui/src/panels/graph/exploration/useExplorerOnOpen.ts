import { useEffect, useEffectEvent, useRef } from "react";

/**
 * An exploration is the explorer's state (board Graph084, frame 11): a newly opened one switches
 * the explorer on, so its steps show and can be taken back. Only a new id does: saving, a restored
 * version or new content of the same exploration leave the viewer's choice alone, and one just
 * saved on this screen (`fresh`) is the viewer's own and is only remembered.
 */
export function useExplorerOnOpen(
  openedId: string | null,
  fresh: boolean,
  switchOn: () => void,
): void {
  const switched = useRef<string | null>(null);
  const turnOn = useEffectEvent(switchOn);
  useEffect(() => {
    if (openedId === null || switched.current === openedId) return;
    switched.current = openedId;
    if (!fresh) turnOn();
  }, [openedId, fresh]);
}
