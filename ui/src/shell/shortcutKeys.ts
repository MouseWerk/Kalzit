import { matchesShortcut } from "../shortcuts/registry";

// The shell's own key checks, apart from the help overlay, which loads on first use.

/**
 * Whether a key press asks for the shortcuts help: "?" on any layout (Shift+ß on German ones),
 * never held down.
 */
export function isHelpShortcut(event: globalThis.KeyboardEvent): boolean {
  return matchesShortcut("help.toggle", event);
}

/**
 * Whether a key press asks to search: "/" on any layout (Shift+7 on German ones); it opens the
 * command palette.
 */
export function isSearchShortcut(event: globalThis.KeyboardEvent): boolean {
  return matchesShortcut("palette.slash", event);
}

/** Whether a key press asks for the command palette: Ctrl+K, or Cmd+K on macOS. */
export function isPaletteShortcut(event: globalThis.KeyboardEvent): boolean {
  return matchesShortcut("palette.key", event);
}
