import {
  ContextMenu,
  type ContextMenuProps,
  type MenuOpening,
} from "../../../components/ContextMenu";
import type { IconName } from "../../../components/Icon";
import type { MenuEntry } from "../../../components/Menu";
import type { ShortcutId } from "../../../shortcuts/registry";

/**
 * The canvas's context menus (Graph 0.8.1 board, frame 3) are the kit's `ContextMenu` (board
 * ContextMenus086, frame 5): its entries and their order stay as the canvas builds them here,
 * and `kitEntries` hands them to the kit unchanged in words and keys.
 */

/** One entry of a canvas menu. */
export type CanvasMenuEntry =
  | {
      kind?: "action";
      key: string;
      label: string;
      icon?: IconName | undefined;
      /** The registry's shortcut that does the same: its keys at the end of the entry. */
      shortcut?: ShortcutId | undefined;
      /** Why the entry can do nothing right now; it stays in the menu, greyed, with this title. */
      unavailable?: string | undefined;
      /** A switch that is on. */
      checked?: boolean | undefined;
      /** A second, quieter text after the label: where an action leaves Kalzit to. */
      note?: string | undefined;
      onSelect: () => void;
    }
  | { kind: "separator"; key: string }
  /** The name of a group of entries ("Aktionen"). */
  | { kind: "group"; key: string; label: string };

/** An open canvas menu: what it is for (a view index; -1 for the canvas) and where it opens. */
export interface CanvasMenu {
  kind: "node" | "edge" | "selection" | "canvas";
  index: number;
  opening: MenuOpening;
}

/** A canvas menu's title, detail and entries as the kit's context menu takes them. */
export function canvasMenuProps(menu: {
  title: string;
  detail?: string;
  entries: readonly CanvasMenuEntry[];
}): { title: string; detail?: string; entries: MenuEntry[] } {
  const entries = kitEntries(menu.entries);
  return menu.detail === undefined
    ? { title: menu.title, entries }
    : { title: menu.title, detail: menu.detail, entries };
}

/**
 * The kit's context menu showing a canvas menu. Its entries go in as a prop, not through
 * `canvasMenuProps` in the panel's render: the React Compiler takes a function given entries
 * whose actions use the canvas's ref as one that reads the ref, and leaves the panel uncompiled.
 */
export function CanvasContextMenu({
  menu,
  ...rest
}: Omit<ContextMenuProps, "title" | "detail" | "entries"> & {
  menu: { title: string; detail?: string; entries: readonly CanvasMenuEntry[] };
}) {
  return <ContextMenu {...canvasMenuProps(menu)} {...rest} />;
}

/** The canvas's entries as the kit's: a switch is a check box item, a group a heading. */
export function kitEntries(entries: readonly CanvasMenuEntry[]): MenuEntry[] {
  return entries.map((entry): MenuEntry => {
    if (entry.kind === "separator") {
      return entry;
    }
    if (entry.kind === "group") {
      return { kind: "heading", key: entry.key, label: entry.label };
    }
    if (entry.checked !== undefined) {
      return {
        kind: "checkbox",
        key: entry.key,
        label: entry.label,
        checked: entry.checked,
        shortcut: entry.shortcut,
        reason: entry.unavailable,
        onSelect: entry.onSelect,
      };
    }
    return {
      key: entry.key,
      label: entry.label,
      icon: entry.icon,
      shortcut: entry.shortcut,
      reason: entry.unavailable,
      note: entry.note,
      onSelect: entry.onSelect,
    };
  });
}
