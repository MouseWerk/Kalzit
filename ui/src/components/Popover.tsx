import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { useEscapeLayer } from "../lib/layers";
import "./popover.css";

// Space kept between the popover and the window's edge, and half of it to its button.
const EDGE = 8;

export interface PopoverProps {
  /** Shown while true; the button that opens it carries `aria-expanded` and `aria-controls={id}`. */
  open: boolean;
  /**
   * Asked to close: `true` when focus goes back to the button (Escape), `false` when it went
   * elsewhere already (a click outside, Tab out of the popover).
   */
  onClose: (returnFocus: boolean) => void;
  /** The button it belongs to: it opens below it, its end on the button's end. */
  anchorRef: RefObject<HTMLElement | null>;
  /** The heading that names it; it takes focus when the popover opens. */
  title: ReactNode;
  /** The level of that heading in the page's outline; 3 by default (inside a section). */
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  /** Its id, for the button's `aria-controls`; generated when left out. */
  id?: string | undefined;
  children: ReactNode;
}

/**
 * A small box of facts or controls next to the button that opened it (board KitCss087, frame
 * 8): a non-modal dialog fixed to the window, so a scrolling dialog or panel does not clip it.
 * It opens below its button and above it where the window has no room below, and stays inside
 * the window. Focus moves to its heading; Escape closes it and returns focus to the button
 * itself (only when it is the topmost layer); a click outside or Tab out of it closes it too.
 */
export function Popover({
  open,
  onClose,
  anchorRef,
  title,
  headingLevel = 3,
  id,
  children,
}: PopoverProps) {
  const generated = useId();
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEscapeLayer(open, () => {
    onClose(true);
    anchorRef.current?.focus();
  });
  const Heading = `h${headingLevel}` as const;

  useEffect(() => {
    if (open) {
      titleRef.current?.focus();
    }
  }, [open]);

  // Written to the element, as styles stay out of JSX.
  const place = useEffectEvent(() => {
    const anchor = anchorRef.current;
    const box = ref.current;
    if (anchor === null || box === null) {
      return;
    }
    const at = anchor.getBoundingClientRect();
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    const left = Math.max(EDGE, Math.min(at.right - width, window.innerWidth - width - EDGE));
    const below = at.bottom + EDGE / 2;
    const top =
      below + height > window.innerHeight - EDGE
        ? Math.max(EDGE, at.top - height - EDGE / 2)
        : below;
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  });

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  });

  const onOutsidePointer = useEffectEvent((event: PointerEvent) => {
    const target = event.target;
    if (
      target instanceof Node &&
      ref.current?.contains(target) !== true &&
      anchorRef.current?.contains(target) !== true
    ) {
      onClose(false);
    }
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const listener = (event: PointerEvent) => onOutsidePointer(event);
    document.addEventListener("pointerdown", listener);
    return () => document.removeEventListener("pointerdown", listener);
  }, [open]);

  if (!open) {
    return null;
  }
  return (
    <div
      ref={ref}
      id={id ?? generated}
      role="dialog"
      aria-labelledby={titleId}
      className="popover"
      // Focusable, so a click on its text keeps focus inside instead of closing it.
      tabIndex={-1}
      onBlur={(event) => {
        // Leaving the popover with Tab closes it, as a menu does.
        const next = event.relatedTarget;
        if (next instanceof Node && !event.currentTarget.contains(next)) {
          onClose(false);
        }
      }}
    >
      <Heading className="popover__title" id={titleId} ref={titleRef} tabIndex={-1}>
        {title}
      </Heading>
      {children}
    </div>
  );
}
