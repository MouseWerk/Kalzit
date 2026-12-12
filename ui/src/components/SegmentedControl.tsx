import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import "./segmented.css";

export interface SegmentedOption<V extends string> {
  value: V;
  label: ReactNode;
  /** One part that cannot be chosen; the others still can. */
  disabled?: boolean | undefined;
  /**
   * The part's name where its label is only an icon or says less than the value (a count after
   * a word needs none); also its tooltip.
   */
  name?: string | undefined;
}

/**
 * A choice of a few values that applies at once (segmented.css): one row of parts, the chosen one
 * with a quiet fill and weight, never the accent. A `radiogroup` of radio buttons: the arrow keys
 * move and choose, Tab leaves the group. Where the row is wider than the room it stands in, the
 * parts become a full-width list, one under the other, instead of wrapping into a grid with an
 * empty cell. Name it with `label` or `labelledBy`.
 */
export function SegmentedControl<V extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
  disabled = false,
  size = "medium",
  className,
}: {
  /** The group's name for screen readers, where no visible label names it. */
  label?: string | undefined;
  /** The id of the visible label that names the group. */
  labelledBy?: string | undefined;
  value: V;
  options: readonly SegmentedOption<V>[];
  onChange: (value: V) => void;
  /** A value that cannot be changed here: shown, but not chosen. */
  disabled?: boolean | undefined;
  /** `small` for a dense toolbar or a panel's own controls (the graph's view and filters). */
  size?: "medium" | "small";
  /** Further classes for the place it sits in (layout only, never a new look). */
  className?: string | undefined;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = options.findIndex((option) => option.value === value);
  // The part reached with Tab: the chosen one while it can be chosen, else the first that can
  // (a disabled button takes no focus, and the group would have no tab stop at all).
  const tabStop =
    chosen >= 0 && options[chosen]?.disabled !== true
      ? chosen
      : Math.max(
          0,
          options.findIndex((o) => o.disabled !== true),
        );
  // Keyed on the values, not the array: callers pass their options inline, a new array per render.
  useStackWhenNarrow(groupRef, JSON.stringify(options.map((option) => option.value)));

  function move(from: number, step: 1 | -1) {
    for (let i = 1; i <= options.length; i += 1) {
      const at = (from + step * i + options.length * i) % options.length;
      const option = options[at];
      if (option !== undefined && option.disabled !== true) {
        refs.current[at]?.focus();
        if (option.value !== value) {
          onChange(option.value);
        }
        return;
      }
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      move(index, 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      move(index, -1);
    }
  }

  return (
    <div
      ref={groupRef}
      className={[
        "segmented-control",
        size === "small" ? "segmented-control--small" : null,
        className ?? null,
      ]
        .filter((part) => part !== null)
        .join(" ")}
      role="radiogroup"
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-disabled={disabled ? true : undefined}
    >
      {options.map((option, index) => (
        // biome-ignore lint/a11y/useSemanticElements: radio buttons as buttons, so a choice applies at once
        <button
          key={option.value}
          ref={(element) => {
            refs.current[index] = element;
          }}
          type="button"
          role="radio"
          className="segmented-control__option"
          aria-checked={option.value === value}
          aria-label={option.name}
          title={option.name}
          tabIndex={index === tabStop ? 0 : -1}
          disabled={disabled || option.disabled === true}
          onClick={() => {
            if (option.value !== value) {
              onChange(option.value);
            }
          }}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The inner width of an element: its content box, without padding. */
function roomOf(element: HTMLElement): number {
  const style = getComputedStyle(element);
  const padding =
    (Number.parseFloat(style.paddingInlineStart) || 0) +
    (Number.parseFloat(style.paddingInlineEnd) || 0);
  return element.clientWidth - padding;
}

/**
 * Marks the group `data-stacked` while its row is wider than the room in its parent. The row's
 * own width is measured as a row each time (the mark taken off for the reading), so the group
 * goes back to a row as soon as there is room again. Measured when the parent's size or the
 * loaded fonts change, and when the options change.
 *
 * The room is the parent's whole content width, so the parent must be the group's own cell: a
 * wrapper or grid cell with nothing else beside the group, which may shrink (`min-width: 0` in a
 * flex or grid row). A sibling beside it in the same parent would take room the check does not
 * see; in development that is reported in the console.
 */
function useStackWhenNarrow(groupRef: { current: HTMLDivElement | null }, optionsKey: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: new options are measured anew
  useLayoutEffect(() => {
    const group = groupRef.current;
    const parent = group?.parentElement;
    if (group === null || group === undefined || parent === null || parent === undefined) {
      return;
    }
    if (import.meta.env.DEV && parent.childElementCount > 1) {
      // biome-ignore lint/suspicious/noConsole: a note for developers only, never in a build
      console.warn(
        "SegmentedControl: its parent holds other elements too; wrap it in a cell of its own, so its width check sees the room it really has.",
        parent,
      );
    }
    const check = () => {
      group.removeAttribute("data-stacked");
      const row = group.getBoundingClientRect().width;
      if (row > roomOf(parent) + 0.5) {
        group.setAttribute("data-stacked", "");
      }
    };
    check();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(check);
    observer?.observe(parent);
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    fonts?.addEventListener("loadingdone", check);
    return () => {
      observer?.disconnect();
      fonts?.removeEventListener("loadingdone", check);
    };
  }, [groupRef, optionsKey]);
}
