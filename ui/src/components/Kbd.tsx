import type { ReactNode } from "react";
import "./kbd.css";

/**
 * One key cap (board Shortcuts, frame 5; KitCss087, frame 8) for a key named in running text,
 * a tooltip or a hint ("Esc"). A whole shortcut with its modifiers and alternatives is `Keys`
 * (shortcuts/Keys.tsx), which is made of these.
 */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
