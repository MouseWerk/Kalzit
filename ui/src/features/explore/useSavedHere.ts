import { useState } from "react";

/**
 * The exploration saved from this screen: it is drawn already, nothing to replay. That holds only
 * while it stays open; once another analysis opens (or none), it is forgotten, so opening it
 * again later replays its steps and switches the explorer on like any other.
 *
 * Returns whether the analysis open (`openId`) was just saved here, and the setter the save
 * handlers call together with adopting the saved analysis.
 */
export function useSavedHere(openId: string | null): [boolean, (id: string) => void] {
  const [savedHere, setSavedHere] = useState<string | null>(null);
  if (savedHere !== null && savedHere !== openId) setSavedHere(null);
  return [savedHere !== null && savedHere === openId, setSavedHere];
}
