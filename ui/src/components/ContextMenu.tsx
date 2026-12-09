import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n";
import { useEscapeLayer } from "../lib/layers";
import { menuItems, moveInMenu } from "../shell/useMenuButton";
import { matchesShortcut } from "../shortcuts/registry";
import { Menu, MenuEntries, type MenuEntry } from "./Menu";
import { type MenuVia, placeAtPoint } from "./pointPlacement";
import "./contextMenu.css";

/**
 * Kalzit's own context menu (board ContextMenus086, frames 2, 7 and 8): the kit's `Menu`, opened
 * at a point instead of at a button. A right click, a long press on touch (500 ms without moving
 * more than 8 px), Shift+F10 or the menu key open it; everywhere else, and where the browser's
 * menu serves better (fields, editors, selected text, images, Shift), the browser's stays.
 *
 * `useContextMenu` gives the handlers for the thing the menu is for and the props of the menu;
 * the graph canvas, which works out what lies under the pointer itself, uses `useContextTrigger`
 * and `ContextMenu` on their own.
 */

/** How long a finger rests before the menu opens, in ms. */
export const LONG_PRESS_MS = 500;
/** How far a finger may move during a long press, in px; further is a drag. */
export const LONG_PRESS_SLOP_PX = 8;
/**
 * How long after the menu opened by key or finger the browser's own menu event (it follows the
 * menu key's release, or the finger's rest on Android) and the click of the lifted finger are
 * swallowed, in ms.
 */
export const LONG_PRESS_SWALLOW_MS = 800;

/** Where text is typed: Shift+F10 and the menu key stay the browser's there. */
const TEXT_PLACES =
  'input:not([type="checkbox"]):not([type="radio"]), textarea, select, ' +
  '[contenteditable]:not([contenteditable="false"]), .cm-editor, .code-editor';
/** Places that keep the browser's menu: what it offers there (paste, spelling, save image). */
const BROWSER_PLACES = `${TEXT_PLACES}, img, [data-browser-menu]`;

/** Whether a point lies on text the person selected: they want to copy or look it up. */
function onSelection(point: { x: number; y: number }): boolean {
  const selection = window.getSelection();
  if (selection === null || selection.isCollapsed) {
    return false;
  }
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (typeof range.getClientRects !== "function") {
      continue;
    }
    for (const box of Array.from(range.getClientRects())) {
      if (
        point.x >= box.left &&
        point.x <= box.right &&
        point.y >= box.top &&
        point.y <= box.bottom
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether a right click (or long press, with no point for the keyboard) at `target` inside
 * `owner` belongs to the browser (board frame 7): text fields and editors, images, flow text
 * marked `data-browser-menu`, selected text under the pointer, and a widget with a menu or keys
 * of its own inside the owner (`role="application"`: the graph canvas, a map, a code editor).
 */
export function browserMenuWanted(
  target: EventTarget | null,
  owner: Element,
  point: { x: number; y: number } | null,
): boolean {
  if (!(target instanceof Element)) {
    return true;
  }
  if (target.closest(BROWSER_PLACES) !== null) {
    return true;
  }
  const app = target.closest('[role="application"]');
  if (app !== null && app !== owner && owner.contains(app)) {
    return true;
  }
  return point !== null && onSelection(point);
}

/** Shift+F10 or the menu key (registry "context.menu"). */
export function isMenuKey(event: Parameters<typeof matchesShortcut>[1]): boolean {
  return matchesShortcut("context.menu", event) || matchesShortcut("context.menuKey", event);
}

/** Where a menu opens: a point, or for the keyboard the box of the focused element. */
export type MenuPoint =
  | { x: number; y: number }
  | { left: number; top: number; right: number; bottom: number };

/** A context menu asked for: where, how, and on what. */
export interface MenuOpening {
  at: MenuPoint;
  via: MenuVia;
  /** The element right clicked, pressed or focused. */
  target: Element;
  /** The element carrying the handlers: the panel, the row, the canvas. */
  owner: HTMLElement;
}

export interface ContextTriggerOptions {
  /** Off: no handler does anything (kiosk, TV, public pages: the browser's menu). */
  enabled?: boolean | undefined;
  /**
   * The browser's menu never shows here, not even with Shift or over a selection (the graph
   * canvas, `role="application"`, board D3).
   */
  always?: boolean | undefined;
}

/** The handlers for the element a context menu is for. */
export interface ContextTriggerProps {
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel?: (event: PointerEvent<HTMLElement>) => void;
  onClickCapture?: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * A long press shared by nested triggers (a row in a panel): the innermost starts the one timer,
 * the outer ones join it. When it fires they are asked in turn, inside out, until one opens its
 * menu; so one press opens one menu, and the outer one only where the inner has none. Any of them
 * ends it (a move, a lift, a second finger anywhere on the page); one that goes away during the
 * press only leaves it, and the press ends when none is left.
 */
interface Press {
  id: number;
  x: number;
  y: number;
  asks: Array<() => boolean>;
  timer: ReturnType<typeof setTimeout>;
  /** Ends the press for a second finger anywhere on the page, not only on its own elements. */
  onOtherFinger: (event: globalThis.PointerEvent) => void;
}

const pressOf = new WeakMap<Event, Press>();

function endPress(press: Press): void {
  clearTimeout(press.timer);
  press.asks.length = 0;
  document.removeEventListener("pointerdown", press.onOtherFinger, true);
}

function leavePress(press: Press, ask: () => boolean): void {
  const at = press.asks.indexOf(ask);
  if (at >= 0) press.asks.splice(at, 1);
  if (press.asks.length === 0) endPress(press);
}

/** Whether an event comes from inside the element in the page, not from a portal in its tree. */
function inside(owner: Element, target: EventTarget | null): target is Element {
  return target instanceof Element && owner.contains(target);
}

/**
 * The handlers that open a context menu: right click, long press, Shift+F10 and the menu key,
 * with the cases of board frame 7 left to the browser. `onOpen` gets where and how, and returns
 * false where it has no menu (a table's header): the browser's menu stays there. Events from a
 * menu drawn in a portal of the element's tree are not the element's and are ignored.
 */
export function useContextTrigger(
  onOpen: (opening: MenuOpening) => boolean,
  { enabled = true, always = false }: ContextTriggerOptions = {},
): ContextTriggerProps {
  // The latest `onOpen`, for handlers and the long press's timer.
  const openRef = useRef(onOpen);
  useLayoutEffect(() => {
    openRef.current = onOpen;
  });
  const open = (opening: MenuOpening) => openRef.current(opening);
  // The press this trigger is part of, and its own question in it.
  const press = useRef<{ shared: Press; ask: () => boolean } | null>(null);
  const fingers = useRef(new Set<number>());
  // Until when the browser's menu event and the lifted finger's click are swallowed.
  const swallowUntil = useRef(0);
  const swallowClick = useRef(false);

  const cancel = () => {
    if (press.current !== null) {
      endPress(press.current.shared);
      press.current = null;
    }
  };
  // Gone during a press (a row drawn anew), this trigger leaves it; the outer ones still answer.
  useEffect(
    () => () => {
      if (press.current !== null) {
        leavePress(press.current.shared, press.current.ask);
        press.current = null;
      }
    },
    [],
  );

  if (!enabled) {
    return {};
  }

  return {
    onContextMenu(event) {
      const owner = event.currentTarget;
      if (!inside(owner, event.target) || event.defaultPrevented) {
        return;
      }
      const pointerType = (event.nativeEvent as { pointerType?: string }).pointerType;
      // The browser's own menu event after a long press or the menu key (never a mouse's).
      if (pointerType !== "mouse" && performance.now() < swallowUntil.current) {
        event.preventDefault();
        return;
      }
      const point = { x: event.clientX, y: event.clientY };
      if (!always && (event.shiftKey || browserMenuWanted(event.target, owner, point))) {
        return;
      }
      cancel();
      // A menu event without a pointer comes from the keyboard: open at the focused element.
      const fromKeys = pointerType === "";
      const opened = open({
        at: fromKeys ? event.target.getBoundingClientRect() : point,
        via: fromKeys ? "keyboard" : pointerType === "touch" ? "touch" : "pointer",
        target: event.target,
        owner,
      });
      if (opened) {
        event.preventDefault();
      }
    },
    onKeyDown(event) {
      const owner = event.currentTarget;
      if (!inside(owner, event.target) || event.defaultPrevented || !isMenuKey(event)) {
        return;
      }
      // In fields and editors the key stays the browser's.
      if (event.target.closest(TEXT_PLACES) !== null) {
        return;
      }
      const opened = open({
        at: event.target.getBoundingClientRect(),
        via: "keyboard",
        target: event.target,
        owner,
      });
      if (opened) {
        event.preventDefault();
        event.stopPropagation();
        swallowUntil.current = performance.now() + LONG_PRESS_SWALLOW_MS;
      }
    },
    onPointerDown(event) {
      if (event.pointerType !== "touch") {
        return;
      }
      // A first finger starts afresh: ids of fingers lifted elsewhere (or on an element that went
      // away) are gone.
      if (event.isPrimary) {
        fingers.current.clear();
      }
      fingers.current.add(event.pointerId);
      cancel();
      // Two fingers zoom or scroll; never a menu.
      if (fingers.current.size > 1 || !inside(event.currentTarget, event.target)) {
        return;
      }
      const owner = event.currentTarget;
      const target = event.target;
      const at = { x: event.clientX, y: event.clientY };
      if (!always && browserMenuWanted(target, owner, null)) {
        return;
      }
      const ask = () => {
        // What was pressed has left the page (a row drawn anew by a refresh): the finger now
        // rests on something else, so the press opens no menu, neither this one nor an outer one.
        if (!target.isConnected || !open({ at, via: "touch", target, owner })) {
          return false;
        }
        swallowUntil.current = performance.now() + LONG_PRESS_SWALLOW_MS;
        swallowClick.current = true;
        return true;
      };
      // An inner trigger already started this press: this one joins it.
      const joined = pressOf.get(event.nativeEvent);
      if (joined !== undefined) {
        joined.asks.push(ask);
        press.current = { shared: joined, ask };
        return;
      }
      const shared: Press = {
        id: event.pointerId,
        ...at,
        asks: [ask],
        timer: setTimeout(() => {
          const asks = [...shared.asks];
          endPress(shared);
          asks.some((each) => each());
        }, LONG_PRESS_MS),
        onOtherFinger: (other) => {
          if (other.pointerType === "touch" && other.pointerId !== shared.id) {
            endPress(shared);
          }
        },
      };
      document.addEventListener("pointerdown", shared.onOtherFinger, true);
      pressOf.set(event.nativeEvent, shared);
      press.current = { shared, ask };
    },
    onPointerMove(event) {
      const held = press.current?.shared;
      if (
        held !== undefined &&
        held.id === event.pointerId &&
        Math.hypot(event.clientX - held.x, event.clientY - held.y) > LONG_PRESS_SLOP_PX
      ) {
        cancel();
      }
    },
    onPointerUp(event) {
      fingers.current.delete(event.pointerId);
      cancel();
    },
    onPointerCancel(event) {
      fingers.current.delete(event.pointerId);
      cancel();
    },
    onClickCapture(event) {
      // The click of the finger lifted after a long press is not a tap on what lay under it.
      if (
        swallowClick.current &&
        inside(event.currentTarget, event.target) &&
        performance.now() < swallowUntil.current
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      swallowClick.current = false;
    },
  };
}

/** Whether focus can rest on an element (the focus goes back to it when the menu closes). */
function focusable(element: Element): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    (element.hasAttribute("tabindex") ||
      element.matches("a[href], button, input, select, textarea"))
  );
}

export interface ContextMenuProps {
  /** Where and how it was opened; null while it is closed. */
  opening: MenuOpening | null;
  /** The name of what the menu is for ("Orders"); with `detail` its heading and accessible name. */
  title: string;
  /** Its kind, quieter ("Panel · Stat"). */
  detail?: string | undefined;
  entries: readonly MenuEntry[];
  /** `refocus`: whether the focus goes back to where the menu was opened from. */
  onClose: (refocus: boolean) => void;
}

/**
 * The menu itself: drawn in the window over a portal at the end of the page's main landmark
 * (else the body), so no panel or table clips it; placed at the pointer, the finger or the
 * focused element and kept inside the window (`placeAtPoint`). The first available entry has the
 * focus; arrow keys (round), Home, End and first letters move (`moveInMenu`, as in every kit
 * menu); Escape and Tab close and give the focus back. A click or right click elsewhere, a scroll
 * that moves what it is for, resizing or leaving the window close it.
 */
export function ContextMenu({ opening, ...rest }: ContextMenuProps) {
  return opening === null ? null : <OpenMenu opening={opening} {...rest} />;
}

function OpenMenu({
  opening,
  title,
  detail,
  entries,
  onClose,
}: ContextMenuProps & { opening: MenuOpening }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  useEscapeLayer(true, () => onClose(true));

  // Where the owner stood when the menu was placed: a scroll that moves it closes the menu.
  const placedAt = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (menu === null) {
      return;
    }
    placedAt.current = opening.owner.getBoundingClientRect();
    // Measured without the limit of an earlier placement.
    menu.style.removeProperty("--menu-max");
    const { width, height } = menu.getBoundingClientRect();
    const view = {
      width: document.documentElement.clientWidth || window.innerWidth,
      height: document.documentElement.clientHeight || window.innerHeight,
    };
    const place = placeAtPoint(opening.at, { width, height }, view, opening.via);
    // Through the CSSOM: the content security policy refuses style attributes, not script.
    menu.style.setProperty("--menu-left", `${place.left}px`);
    menu.style.setProperty("--menu-top", `${place.top}px`);
    if (place.maxHeight !== null) {
      menu.style.setProperty("--menu-max", `${place.maxHeight}px`);
    }
    const items = menuItems(menu);
    (items.find((item) => item.getAttribute("aria-disabled") !== "true") ?? items[0])?.focus();
  }, [opening]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target) !== true) {
        close(false);
      }
    };
    const away = () => close(false);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target) === true) {
        return;
      }
      // The scroll event of a scroll that ended right before the menu opened can come a frame
      // late; it leaves the owner where it was and does not count.
      const start = placedAt.current;
      const now = opening.owner.getBoundingClientRect();
      if (
        start !== null &&
        Math.abs(now.top - start.top) < 1 &&
        Math.abs(now.left - start.left) < 1
      ) {
        return;
      }
      close(false);
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [opening]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // What lies under the menu (a panel, the canvas) does not take its keys.
    event.stopPropagation();
    if (event.key === "Tab") {
      event.preventDefault();
      onClose(true);
      return;
    }
    if (event.key === " " && document.activeElement instanceof HTMLAnchorElement) {
      // Space chooses a link item as it chooses a button.
      event.preventDefault();
      document.activeElement.click();
      return;
    }
    if (moveInMenu(event, ref.current)) {
      event.preventDefault();
    }
  }

  const host = opening.owner.closest("main") ?? document.body;
  const label =
    detail === undefined ? title : t("contextMenu.label", { name: title, kind: detail });
  return createPortal(
    <Menu
      ref={ref}
      label={label}
      className="context-menu"
      data-via={opening.via}
      onKeyDown={onKeyDown}
      // A right click in the menu does nothing; it neither opens the browser's nor another one.
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      // Its own clicks are not clicks on what it is for (a drag, a selection).
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="context-menu__head" role="presentation">
        <span className="context-menu__title truncate" title={title}>
          {title}
        </span>
        {detail === undefined ? null : (
          <span className="context-menu__detail truncate" title={detail}>
            {detail}
          </span>
        )}
      </div>
      <MenuEntries entries={entries} onChosen={onClose} />
    </Menu>,
    host,
  );
}

/** What a context menu shows, given to `useContextMenu`. */
export interface ContextMenuSpec extends ContextTriggerOptions {
  title: string;
  detail?: string | undefined;
  entries: readonly MenuEntry[];
  /** Called as the menu opens (edit mode selects the panel). */
  onOpen?: (() => void) | undefined;
  /**
   * Where the focus goes back to after a right click or long press; by default the element the
   * handlers are on when it can hold focus, else where the focus was. After the keyboard it is
   * always where the focus was.
   */
  returnFocus?: (() => HTMLElement | null) | undefined;
}

/**
 * A context menu for one thing: spread `trigger` on its element and render
 * `<ContextMenu {...menu.props} />` anywhere below it. `open` says whether it is open, so the
 * thing can show the quiet tint of hover meanwhile.
 */
export function useContextMenu(spec: ContextMenuSpec) {
  const [opening, setOpening] = useState<MenuOpening | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const trigger = useContextTrigger(
    (next) => {
      const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      returnTo.current =
        next.via === "keyboard"
          ? before
          : (spec.returnFocus?.() ?? (focusable(next.owner) ? next.owner : before));
      spec.onOpen?.();
      setOpening(next);
      return true;
    },
    { enabled: spec.enabled, always: spec.always },
  );
  const props: ContextMenuProps = {
    opening,
    title: spec.title,
    detail: spec.detail,
    entries: spec.entries,
    onClose: (refocus) => {
      setOpening(null);
      const back = returnTo.current;
      returnTo.current = null;
      if (refocus && back?.isConnected === true) {
        back.focus();
      }
    },
  };
  return { trigger, props, open: opening !== null };
}

/**
 * Sections of a menu in their fixed order, as one list: a section with a label becomes a group
 * under its heading, one without stands as it is (links, the lone Remove). Empty sections are
 * left out, and a separator stands between the ones that are there.
 */
export function menuInGroups(
  sections: readonly { key: string; label?: string; entries: readonly MenuEntry[] }[],
): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const section of sections) {
    if (section.entries.length === 0) {
      continue;
    }
    if (out.length > 0) {
      out.push({ kind: "separator", key: `${section.key}:separator` });
    }
    if (section.label === undefined) {
      out.push(...section.entries);
    } else {
      out.push({ kind: "group", key: section.key, label: section.label, entries: section.entries });
    }
  }
  return out;
}

/**
 * A trigger's handlers together with an element's own ones (a list's arrow keys): where both have
 * one, the element's runs first, then the trigger's.
 */
export function withTrigger<P extends object>(own: P, trigger: ContextTriggerProps) {
  const out: Record<string, unknown> = { ...(own as Record<string, unknown>) };
  for (const [name, handler] of Object.entries(trigger)) {
    const first = out[name];
    out[name] =
      typeof first === "function"
        ? (event: unknown) => {
            first(event);
            handler(event);
          }
        : handler;
  }
  return out as P & ContextTriggerProps;
}

/** A list row's context menu: what its "…" holds, under its name and kind. */
export interface RowMenu {
  title: string;
  detail?: string | undefined;
  entries: readonly MenuEntry[];
}

/** The row's "…" button, else the row's first link: where the focus goes back to. */
function rowFocusTarget(row: Element): HTMLElement | null {
  const button = row.querySelector<HTMLElement>('[aria-haspopup="menu"]');
  if (button !== null) {
    return button;
  }
  return row.querySelector<HTMLElement>("a[href], button") ?? null;
}

/**
 * Context menus for the rows of a list (board ContextMenus086, frame 6): the entries of a row's
 * "…" on a right click, a long press, Shift+F10 or the menu key in that row. Spread `trigger` on
 * the list (the table, the `ul`), `row(key)` on each row and render
 * `<ContextMenu {...menu.props} />` once. The menu is for the row under the pointer or with the
 * focus, never for the selection (D7); outside a row (the header) or for a row without entries
 * the browser's menu stays. The row keeps the quiet tint of hover while its menu is open.
 */
export function useRowContextMenu(
  menuFor: (key: string) => RowMenu | null,
  options: ContextTriggerOptions = {},
) {
  const [open, setOpen] = useState<{ key: string; opening: MenuOpening } | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const trigger = useContextTrigger((next) => {
    const row = next.target.closest("[data-menu-row]");
    if (!(row instanceof HTMLElement) || !next.owner.contains(row)) {
      return false;
    }
    const key = row.dataset.menuRow ?? "";
    const menu = menuFor(key);
    if (menu === null || menu.entries.length === 0) {
      return false;
    }
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    returnTo.current = next.via === "keyboard" ? before : (rowFocusTarget(row) ?? before);
    // Placed at the row for the keyboard, not at the cell or link with the focus.
    setOpen({
      key,
      opening: {
        ...next,
        owner: row,
        at: next.via === "keyboard" ? next.target.getBoundingClientRect() : next.at,
      },
    });
    return true;
  }, options);
  const menu = open === null ? null : menuFor(open.key);
  const props: ContextMenuProps = {
    // A row that went away (deleted, filtered out) takes its menu with it.
    opening: menu === null ? null : (open?.opening ?? null),
    title: menu?.title ?? "",
    detail: menu?.detail,
    entries: menu?.entries ?? [],
    onClose: (refocus) => {
      setOpen(null);
      const back = returnTo.current;
      returnTo.current = null;
      if (refocus && back?.isConnected === true) {
        back.focus();
      }
    },
  };
  return {
    trigger,
    props,
    /** The attributes of the row with this key. */
    row: (key: string) => ({
      "data-menu-row": key,
      "data-menu-open": open?.key === key && menu !== null ? "" : undefined,
    }),
  };
}
