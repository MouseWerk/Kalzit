import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useEscapeLayer } from "../lib/layers";
import { useBackGuard } from "../lib/useBackGuard";

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** A swipe to the left closes the drawer past this share of its width, or when it is quick. */
const SWIPE_CLOSE_SHARE = 0.4;
/** Pixels per millisecond: a flick shorter than the share above still closes. */
const SWIPE_CLOSE_SPEED = 0.5;

/** What Tab reaches in `root`: not disabled, and not inside a hidden or inert part. */
function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.closest("[hidden], [inert]") === null,
  );
}

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * The sidebar as a drawer from the left on narrow screens (board MobileNav): a modal dialog over
 * the page. Opening puts the focus on the current page in its list; Tab stays inside; Escape (after
 * an open menu inside it), the browser's Back button, a swipe to the left and a navigation close
 * it. Focus then returns to the menu button, or after a navigation to the new page. The page behind
 * does not scroll while it is open. Wide again, it is closed.
 */
export function useDrawer({
  narrow,
  pathname,
  panelRef,
  openerRef,
}: {
  narrow: boolean;
  pathname: string;
  panelRef: RefObject<HTMLElement | null>;
  openerRef: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  // A navigation closes it, as does the window growing past the breakpoint.
  const [seen, setSeen] = useState({ pathname, narrow });
  if (seen.pathname !== pathname || seen.narrow !== narrow) {
    setSeen({ pathname, narrow });
    if (open) {
      setOpen(false);
    }
  }
  const shown = open && narrow;
  const close = () => setOpen(false);

  useEscapeLayer(shown, close);
  useBackGuard(shown, { onClose: close, hasInput: () => false, onKept: () => {} });

  useLayoutEffect(() => {
    if (!shown) {
      return;
    }
    const panel = panelRef.current;
    if (panel !== null) {
      const target =
        panel.querySelector<HTMLElement>('nav [aria-current="page"]') ??
        panel.querySelector<HTMLElement>('nav [aria-current="true"]') ??
        focusables(panel)[0];
      target?.focus();
    }
    // The page behind keeps its place: on a phone the document is the scroll container.
    const root = document.documentElement;
    root.dataset.drawerOpen = "";
    return () => {
      delete root.dataset.drawerOpen;
    };
  }, [shown, panelRef]);

  // Where the focus goes once it closed: after the commit, since React puts the focus back where
  // it was before a commit that moved it.
  const currentPath = useEffectEvent(() => pathname);
  useEffect(() => {
    if (!shown) {
      return;
    }
    const from = currentPath();
    return () => {
      if (currentPath() === from) {
        const opener = openerRef.current;
        if (opener?.isConnected) {
          opener.focus();
          return;
        }
        // The menu button is gone (the window grew past 48rem): the focus stays where it is in
        // the column, and only a focus lost with the drawer goes to the page.
        const active = document.activeElement;
        if (active !== null && active !== document.body && active.isConnected) {
          return;
        }
      }
      // After a navigation, on the new page: its main area, whose heading is read first. Not the
      // heading itself: the old page's may still stand there while the new one loads, and the
      // focus would be lost with it.
      document.getElementById("main")?.focus();
    };
  }, [shown, openerRef]);

  // Tab stays inside, as in a dialog; focus on the drawer itself counts as before the first.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const panel = panelRef.current;
    if (!shown || event.key !== "Tab" || panel === null) {
      return;
    }
    const items = focusables(panel);
    const first = items[0];
    const last = items.at(-1);
    if (first === undefined || last === undefined) {
      event.preventDefault();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // A swipe to the left closes it (never one from the screen's edge to open it: that is the
  // system's Back gesture). It follows the finger unless motion is reduced.
  const swipe = useRef<{ id: number; x: number; y: number; at: number; dx: number } | null>(null);
  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "touch" || !shown) return;
    swipe.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
      dx: 0,
    };
  }
  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const start = swipe.current;
    if (start === null || start.id !== event.pointerId) return;
    const dx = Math.min(0, event.clientX - start.x);
    // Mostly up or down: the list scrolls, the drawer stays.
    if (start.dx === 0 && Math.abs(event.clientY - start.y) > Math.abs(dx)) {
      swipe.current = null;
      return;
    }
    start.dx = dx;
    if (!reducedMotion()) {
      event.currentTarget.style.translate = `${dx}px 0`;
      event.currentTarget.style.transition = "none";
    }
  }
  function onPointerEnd(event: PointerEvent<HTMLElement>) {
    const start = swipe.current;
    if (start === null || start.id !== event.pointerId) return;
    swipe.current = null;
    const panel = event.currentTarget;
    panel.style.removeProperty("translate");
    panel.style.removeProperty("transition");
    const width = panel.getBoundingClientRect().width;
    const speed = -start.dx / Math.max(1, event.timeStamp - start.at);
    if (-start.dx > width * SWIPE_CLOSE_SHARE || (start.dx < 0 && speed > SWIPE_CLOSE_SPEED)) {
      close();
    }
  }

  return {
    open: shown,
    show: () => setOpen(true),
    close,
    toggle: () => setOpen((current) => !current),
    panelProps: {
      onKeyDown,
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
    },
  };
}
