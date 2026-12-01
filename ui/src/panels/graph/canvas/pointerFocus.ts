import { type FocusEvent, type PointerEvent, useRef } from "react";

/** The attribute that marks a drawing focused with the pointer (graph.css, styles/base.css). */
export const POINTER_FOCUS = "data-pointer-focus";

/**
 * Marks the drawing while it holds a focus that came from the pointer. Chromium counts such a
 * focus as visible after the first key (Escape to clear a selection), which drew the keyboard's
 * ring around the whole drawing in use; the marked drawing shows none. The mark is set only when
 * a pointer press leads to the drawing's own focus (a touch that Sigma keeps from focusing sets
 * nothing), and goes when the drawing itself gets the focus from the keyboard or loses it, so the
 * next Tab into the drawing shows the ring again. Buttons inside the drawing are never marked.
 */
export function usePointerFocusMark(): {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
} {
  // A press is under way: the focus that follows it (before the release) came from the pointer.
  const pressed = useRef(false);
  return {
    onPointerDown: (event) => {
      pressed.current = true;
      // Already focused: no focus event follows, the press itself marks the drawing.
      if (document.activeElement === event.currentTarget) {
        event.currentTarget.setAttribute(POINTER_FOCUS, "");
      }
    },
    onPointerUp: () => {
      pressed.current = false;
    },
    onPointerCancel: () => {
      pressed.current = false;
    },
    onFocus: (event) => {
      const fromPointer = pressed.current;
      pressed.current = false;
      // A button inside the drawing took the focus: it is not the drawing's own.
      if (event.target !== event.currentTarget) return;
      if (fromPointer) {
        event.currentTarget.setAttribute(POINTER_FOCUS, "");
      } else {
        event.currentTarget.removeAttribute(POINTER_FOCUS);
      }
    },
    onBlur: (event) => {
      // The drawing itself loses the focus (to a button inside it or anywhere else).
      if (event.target === event.currentTarget) {
        event.currentTarget.removeAttribute(POINTER_FOCUS);
      }
    },
  };
}
