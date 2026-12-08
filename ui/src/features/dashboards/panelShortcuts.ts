import { type RefObject, useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { openLayerCount } from "../../lib/layers";
import { isTypingTarget } from "../../shell/sidebarState";
import { isMac } from "../../shortcuts/platform";
import { matchesShortcut, type ShortcutId } from "../../shortcuts/registry";
import type { LinkedAnalysis, LinkedPanel } from "./api";
import type { PanelModel } from "./model";

/** What the panel shortcuts in edit mode do: E, Ctrl+D, Ctrl+C, Ctrl+V and Delete. */
export type PanelShortcut = "edit" | "duplicate" | "copy" | "paste" | "remove";

/** The registry's shortcut for each (shortcuts/builtins.ts, area "dashboardEdit"). */
const PANEL_SHORTCUTS: Record<PanelShortcut, ShortcutId> = {
  edit: "panel.edit",
  duplicate: "panel.duplicate",
  copy: "panel.copy",
  paste: "panel.paste",
  remove: "panel.remove",
};

/** Widgets with keys of their own: a shortcut pressed inside them stays theirs. */
const OWN_KEYS =
  '[role="application"], [role="grid"], [role="tree"], [role="treegrid"], [role="menu"], ' +
  '[role="listbox"], [role="slider"], [role="tablist"]';

/**
 * The panel shortcut a key press asks for, or null. Never while typing (fields, query editors),
 * inside a widget with keys of its own, under an open menu or dialog, or with Alt. Ctrl stands
 * for Cmd on macOS, where Backspace deletes as well (its keyboards have no Delete key).
 */
export function panelShortcutOf(event: KeyboardEvent, mac = isMac()): PanelShortcut | null {
  if (event.defaultPrevented || event.altKey || event.isComposing || openLayerCount() > 0) {
    return null;
  }
  const target = event.target;
  if (isTypingTarget(target) || (target instanceof Element && target.closest(OWN_KEYS) !== null)) {
    return null;
  }
  const platform = mac ? "mac" : "other";
  return (
    (Object.keys(PANEL_SHORTCUTS) as PanelShortcut[]).find((shortcut) =>
      matchesShortcut(PANEL_SHORTCUTS[shortcut], event, platform),
    ) ?? null
  );
}

/** The panel card under the mouse pointer, if any. */
export function hoveredPanelId(root: ParentNode = document): string | null {
  const cards = root.querySelectorAll("[data-panel-id]:hover");
  return cards[cards.length - 1]?.getAttribute("data-panel-id") ?? null;
}

/**
 * Runs the panel shortcuts while `enabled` (edit mode, nothing else open). `run` gets the
 * shortcut and the panels it may be for: the one whose card holds focus, and the one under the
 * pointer (the caller decides which shortcuts follow the pointer, else it takes the selected
 * panel). Copying gives way to text selected on the page.
 */
export function usePanelShortcuts(
  enabled: boolean,
  run: (shortcut: PanelShortcut, focusedId: string | null, hoveredId: string | null) => boolean,
): void {
  const onShortcut = useEffectEvent(run);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = panelShortcutOf(event);
      if (shortcut === null) {
        return;
      }
      if (shortcut === "copy" && (window.getSelection()?.toString() ?? "") !== "") {
        return;
      }
      const card = event.target instanceof Element ? event.target.closest("[data-panel-id]") : null;
      if (onShortcut(shortcut, card?.getAttribute("data-panel-id") ?? null, hoveredPanelId())) {
        event.preventDefault();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}

/**
 * What V and I do for one panel card (board Panels, decision 2): view it, inspect it; and E in
 * the normal view, which opens it in the editor (board ContextMenus086, D11).
 */
export interface PanelKeyActions {
  view?: (() => void) | undefined;
  inspect?: (() => void) | undefined;
  edit?: (() => void) | undefined;
}

// The actions of each panel card on the page, by its element.
const cardActions = new WeakMap<Element, PanelKeyActions>();

/**
 * Registers what V and I do for the panel card `card` holds, while it is on the page. The
 * actions are read when the key is pressed, so they may change with every render.
 */
export function usePanelKeyActions(
  card: RefObject<HTMLElement | null>,
  actions: PanelKeyActions,
): void {
  const view = useEffectEvent(() => actions.view?.());
  const inspect = useEffectEvent(() => actions.inspect?.());
  const edit = useEffectEvent(() => actions.edit?.());
  const hasView = actions.view !== undefined;
  const hasInspect = actions.inspect !== undefined;
  const hasEdit = actions.edit !== undefined;
  useEffect(() => {
    const element = card.current;
    if (element === null) {
      return;
    }
    cardActions.set(element, {
      view: hasView ? () => view() : undefined,
      inspect: hasInspect ? () => inspect() : undefined,
      edit: hasEdit ? () => edit() : undefined,
    });
    return () => {
      cardActions.delete(element);
    };
  }, [card, hasView, hasInspect, hasEdit]);
}

/** V, I or E, with the same limits as the other panel keys (`panelShortcutOf`), or null. */
export function panelViewKeyOf(event: KeyboardEvent): "view" | "inspect" | "edit" | null {
  if (event.defaultPrevented || event.altKey || event.isComposing || openLayerCount() > 0) {
    return null;
  }
  const target = event.target;
  if (isTypingTarget(target) || (target instanceof Element && target.closest(OWN_KEYS) !== null)) {
    return null;
  }
  return matchesShortcut("panel.view", event)
    ? "view"
    : matchesShortcut("panel.inspect", event)
      ? "inspect"
      : matchesShortcut("panel.edit", event)
        ? "edit"
        : null;
}

/**
 * Runs V and I for the panel with the focus, else the one under the pointer, in the normal view
 * and in edit mode (board Panels, decision 2): V shows it alone, I inspects it. E opens it in
 * the editor in the normal view; in edit mode the card has no E action and edit mode's own panel
 * keys take it. Without such a panel they do nothing. While a panel is shown alone, V leaves that
 * view (`onLeaveView`).
 */
export function usePanelViewKeys(enabled: boolean, onLeaveView: (() => void) | undefined): void {
  // Read when the key comes, not when the listener was added: V right after V must leave.
  const leave = useEffectEvent((): boolean => {
    onLeaveView?.();
    return onLeaveView !== undefined;
  });
  useEffect(() => {
    if (!enabled) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      const key = panelViewKeyOf(event);
      if (key === null) {
        return;
      }
      if (key === "view" && leave()) {
        event.preventDefault();
        return;
      }
      const focused =
        event.target instanceof Element ? event.target.closest("[data-panel-id]") : null;
      const hovered = [...document.querySelectorAll("[data-panel-id]:hover")].at(-1) ?? null;
      const card = focused ?? hovered;
      const action = card === null ? undefined : cardActions.get(card)?.[key];
      if (action !== undefined) {
        event.preventDefault();
        action();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}

/** A copied panel, with the library panel or saved analysis it shows, to paste anywhere. */
export interface CopiedPanel {
  /** The organization it was copied in; it pastes only there (sources and links are per org). */
  orgId: string;
  panel: PanelModel;
  library?: LinkedPanel | undefined;
  analysis?: LinkedAnalysis | undefined;
}

// For this page view only: what was copied stays in memory, never in the browser's storage.
let copied: CopiedPanel | null = null;
const listeners = new Set<() => void>();

export function copyPanel(entry: CopiedPanel): void {
  copied = { ...entry, panel: structuredClone(entry.panel) };
  for (const listener of listeners) listener();
}

function current(): CopiedPanel | null {
  return copied;
}

/** The copied panel, when it was copied in this organization. */
export function copiedPanel(orgId: string): CopiedPanel | null {
  return copied?.orgId === orgId ? copied : null;
}

/** The copied panel of this organization, re-rendering when another is copied. */
export function useCopiedPanel(orgId: string): CopiedPanel | null {
  const entry = useSyncExternalStore((onChange) => {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
  }, current);
  return entry?.orgId === orgId ? entry : null;
}

/** Forgets the copied panel (tests). */
export function clearCopiedPanel(): void {
  copied = null;
  for (const listener of listeners) listener();
}
