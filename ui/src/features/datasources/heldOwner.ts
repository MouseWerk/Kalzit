import { useEffect, useId } from "react";
import { releaseOwner } from "./graphStream";

/**
 * The owner id of one mounted view that reads graphs (a panel, Explore): its held results are
 * its own, its next read releases them, and so does unmounting (board Graph087, frame 17). The
 * release waits a moment, so a view mounted again at once (React's strict mode, a moved panel)
 * keeps them.
 */
export function useHeldOwner(scope: string): string {
  const owner = `${scope}\u0000${useId()}`;
  useEffect(() => {
    const timer = pending.get(owner);
    if (timer !== undefined) {
      clearTimeout(timer);
      pending.delete(owner);
    }
    return () => {
      pending.set(
        owner,
        setTimeout(() => {
          pending.delete(owner);
          releaseOwner(owner);
        }, RELEASE_DELAY_MS),
      );
    };
  }, [owner]);
  return owner;
}

const RELEASE_DELAY_MS = 1_000;
const pending = new Map<string, ReturnType<typeof setTimeout>>();
