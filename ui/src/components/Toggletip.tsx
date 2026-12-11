import { type ReactNode, useId, useState } from "react";
import { isComposingKey } from "../lib/ime";
import { type TooltipAnchor, visibleBox } from "../lib/tooltipPlace";
import { buttonClass } from "./Button";
import { FloatingTooltip } from "./FloatingTooltip";
import { Icon, type IconName } from "./Icon";
import { useTip } from "./useTip";
import "./iconButton.css";
import "./toggletip.css";

export interface ToggletipProps {
  /** The button's accessible name: what the text is about ("Über Umsatz je Region"). */
  label: string;
  /** The text: a description of a few lines, read as the button's description. */
  children: ReactNode;
  /** The button's icon; `info` by default. */
  icon?: IconName;
  /** Which edge of the button the text lines up with: its start (default) or its end. */
  align?: "start" | "end";
}

/**
 * A small info button with a text of a few lines about something next to it (a panel's
 * description, what a setting does). The text shows on hover and on keyboard focus, and stays
 * open when the button is pressed (on a phone, a tap), until the next press, Escape or focus
 * leaving the button (WCAG 1.4.13). It lies above the whole page, so a card or panel that clips
 * cannot cut it. For a control's name use `WithTooltip` (IconButton); for controls inside the
 * box use `Popover`: a toggletip holds text only.
 *
 * Screen readers get the text as the button's description at all times, from a hidden copy; the
 * floating box is only for the eyes.
 */
export function Toggletip({ label, children, icon = "info", align = "start" }: ToggletipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { anchorRef, shown, handlers } = useTip();

  function tipAnchor(): TooltipAnchor | null {
    const anchor = anchorRef.current;
    if (anchor === null || visibleBox(anchor) === null) {
      return null;
    }
    const { left, top, right, bottom } = anchor.getBoundingClientRect();
    return { control: { left, top, right, bottom }, side: "below", align };
  }

  return (
    <span className="tip-anchor" ref={anchorRef} {...handlers}>
      <button
        type="button"
        className={buttonClass({ variant: "ghost", className: "icon-button toggletip__button" })}
        aria-label={label}
        aria-describedby={id}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          // An open text closes first; the layer below (a dialog) keeps its Escape for later.
          if (event.key === "Escape" && open && !isComposingKey(event)) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <Icon name={icon} />
      </button>
      <span id={id} className="visually-hidden">
        {children}
      </span>
      {open || shown ? (
        <FloatingTooltip className="toggletip" anchor={tipAnchor}>
          <span aria-hidden="true">{children}</span>
        </FloatingTooltip>
      ) : null}
    </span>
  );
}
