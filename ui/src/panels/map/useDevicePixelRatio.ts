import { useEffect, useState } from "react";

const current = () => (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);

/**
 * The device pixel ratio, kept current: it changes when the window moves to a screen with another
 * density or the browser zooms. A media query on the present ratio reports the change; then it is
 * asked anew for the next one.
 */
export function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(current);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const change = () => setRatio(current());
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [ratio]);
  return ratio;
}
