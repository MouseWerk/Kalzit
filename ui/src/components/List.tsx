import {
  type FocusEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type LiHTMLAttributes,
  type ReactNode,
  type Ref,
  useState,
} from "react";

const FIELD = /^(INPUT|SELECT|TEXTAREA)$/;

/**
 * Arrow-key navigation for a list of rows (roving tab index): one row is in the tab order, Up and
 * Down move between rows, Home and End jump. The controls inside a row stay reachable with Tab;
 * keys typed into a field are left to the field. Spread `listProps` on the `List` and
 * `rowProps(index)` on each `Row`.
 */
export function useRowKeys(count: number) {
  const [active, setActive] = useState(0);
  const current = Math.max(0, Math.min(active, count - 1));

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      return;
    }
    const target = event.target as HTMLElement;
    if (FIELD.test(target.tagName)) {
      return;
    }
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-row]"));
    const row = target.closest<HTMLElement>("[data-row]");
    const index = row === null ? -1 : rows.indexOf(row);
    let next: HTMLElement | undefined;
    if (event.key === "Home") {
      next = rows[0];
    } else if (event.key === "End") {
      next = rows.at(-1);
    } else if (event.key === "ArrowDown") {
      next = rows[Math.min(index + 1, rows.length - 1)];
    } else {
      next = rows[Math.max(index - 1, 0)];
    }
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
    }
  }

  return {
    listProps: { onKeyDown },
    rowProps: (index: number) => ({
      "data-row": "",
      tabIndex: index === current ? 0 : -1,
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (event.target === event.currentTarget) {
          setActive(index);
        }
      },
    }),
  };
}

interface ListProps extends Omit<HTMLAttributes<HTMLUListElement>, "className"> {
  /** The list's accessible name, when no heading right before it names it. */
  label?: string | undefined;
  /** Inside a card, which draws the frame: no frame of its own. */
  flush?: boolean;
  className?: string | undefined;
  ref?: Ref<HTMLUListElement>;
  children: ReactNode;
}

/** A framed list of rows that sit flush against each other, divided by a line. */
export function List({ label, flush = false, className, ref, children, ...rest }: ListProps) {
  const classes = ["list", flush ? "list--flush" : null, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <ul ref={ref} className={classes} aria-label={label} {...rest}>
      {children}
    </ul>
  );
}

export interface RowProps extends Omit<LiHTMLAttributes<HTMLLIElement>, "className" | "title"> {
  /** The record's name. */
  title?: ReactNode;
  /** The element of the title: a heading where rows are the sections of a card. */
  titleAs?: "span" | "h3" | "h4";
  /** A quieter line under the title (a role, a date, a description). */
  meta?: ReactNode;
  /** A quiet fact in a column of its own, after the title (a count, a date). */
  detail?: ReactNode;
  /** An icon or picture before the title. */
  leading?: ReactNode;
  /** Buttons and badges at the row's end. */
  actions?: ReactNode;
  /**
   * `comfortable` for settings and account rows with a description; `compact` (default) for
   * records as in the tables.
   */
  density?: "compact" | "comfortable";
  /**
   * The row is a link or a button as a whole: it takes the hover tint. A record whose own
   * controls do the work is not interactive.
   */
  interactive?: boolean;
  /** Reached through a search or a link: a quiet tint for a moment, never a frame. */
  found?: boolean;
  className?: string | undefined;
  ref?: Ref<HTMLLIElement>;
  /** Further content between the title and the actions (a second column of details). */
  children?: ReactNode;
}

/** One row of a `List`: leading icon, title and meta, further detail, actions at the end. */
export function Row({
  title,
  titleAs: Title = "span",
  meta,
  detail,
  leading,
  actions,
  density = "compact",
  interactive = false,
  found = false,
  className,
  ref,
  children,
  ...rest
}: RowProps) {
  const classes = [
    "list__row",
    density === "comfortable" ? "list__row--comfortable" : null,
    interactive ? "list__row--interactive" : null,
    found ? "list__row--found" : null,
    className ?? null,
  ]
    .filter((part) => part !== null)
    .join(" ");
  const hasMain = title !== undefined || meta !== undefined;
  return (
    <li ref={ref} className={classes} {...rest}>
      {leading === undefined ? null : <span className="list__leading">{leading}</span>}
      {hasMain ? (
        <div className="list__main">
          {title === undefined ? null : <Title className="list__title">{title}</Title>}
          {meta === undefined || meta === null ? null : <span className="list__meta">{meta}</span>}
        </div>
      ) : null}
      {detail === undefined || detail === null ? null : (
        <span className="list__meta">{detail}</span>
      )}
      {children}
      {actions === undefined || actions === null ? null : (
        <div className="list__actions" data-layout="row">
          {actions}
        </div>
      )}
    </li>
  );
}
