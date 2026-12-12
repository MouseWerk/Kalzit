import { Link, useRouter } from "@tanstack/react-router";
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
  /** A count after the label (results, problems): muted digits, never a colored badge. */
  count?: number | string | undefined;
  /** Shown, but it cannot be chosen now; the arrow keys pass over it. */
  disabled?: boolean | undefined;
}

/**
 * A tab set: one row of tabs that switch the panel below (`TabPanel`). The chosen tab has a quiet
 * neutral tint and a stronger weight, never an accent line. The arrow keys, Home and End move
 * between the tabs and choose at once; Tab goes on into the panel. On a phone the row scrolls
 * sideways instead of wrapping, and the chosen tab is scrolled into the row's view.
 */
export function Tabs<K extends string>({
  label,
  idBase,
  tabs,
  value,
  onChange,
  size = "medium",
}: {
  /** The tab set's name for screen readers. */
  label: string;
  /** A unique prefix for the ids that tie each tab to its panel (`useId()`). */
  idBase: string;
  tabs: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /** `small` for a pane's or a dialog's tabs inside a dense area (the lower pane, a drawer). */
  size?: "medium" | "small";
}) {
  const listRef = useRef<HTMLDivElement>(null);
  // Null outside a router (a dialog's tabs in a test): the tab set works without one.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;
  // The chosen tab in the row's view, also when it was chosen from outside (an address). Now,
  // and again after each navigation has rendered: a tab kept in the address changes the
  // location, and the router's scroll restoration (subscribed before any page) then puts back
  // where the row stood for the old address, however late the new location commits.
  useLayoutEffect(() => {
    const reveal = () => {
      const list = listRef.current;
      const tab = document.getElementById(tabId(idBase, value));
      if (list !== null && tab !== null && list.contains(tab)) {
        revealInRow(list, tab);
      }
    };
    reveal();
    return router?.subscribe("onRendered", reveal);
  }, [idBase, value, router]);
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((tab) => tab.key === value);
    const open = (index: number) => tabs[index]?.disabled !== true;
    // The next tab that can be chosen in a direction, from (and without) `from`.
    const step = (from: number, by: 1 | -1) => {
      for (let i = 1; i <= tabs.length; i += 1) {
        const index = (from + by * i + tabs.length * i) % tabs.length;
        if (open(index)) return index;
      }
      return undefined;
    };
    let next: number | undefined;
    if (event.key === "ArrowRight") next = step(at, 1);
    if (event.key === "ArrowLeft") next = step(at, -1);
    if (event.key === "Home") next = step(-1, 1);
    if (event.key === "End") next = step(tabs.length, -1);
    const tab = next === undefined ? undefined : tabs[next];
    if (tab === undefined || tab.key === value) {
      if (tab !== undefined) event.preventDefault();
      return;
    }
    event.preventDefault();
    onChange(tab.key);
    document.getElementById(tabId(idBase, tab.key))?.focus();
  }
  return (
    <div
      ref={listRef}
      className={size === "small" ? "tabs tabs--small" : "tabs"}
      role="tablist"
      aria-label={label}
      onKeyDown={move}
    >
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          id={tabId(idBase, tab.key)}
          className="tabs__tab"
          aria-selected={tab.key === value}
          aria-controls={panelId(idBase)}
          tabIndex={tab.key === value ? 0 : -1}
          disabled={tab.disabled === true}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
          {/* The space keeps label and count apart in the name ("Fehler 3"); the gap draws it. */}
          {tab.count === undefined ? null : (
            <>
              {" "}
              <span className="tabs__count">{tab.count}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

export interface TabLinkItem {
  key: string;
  label: ReactNode;
  /** The page it opens: a path of the app, with `$name` parts filled from `params`. */
  to: string;
  params?: Record<string, string> | undefined;
  /** A count after the label: muted digits, never a colored badge. */
  count?: number | string | undefined;
}

/**
 * Tabs that are pages: a named navigation of links in the tab look, the current page marked
 * `aria-current="page"` with the same quiet tint and weight as a chosen tab. Each tab is a link
 * with its own address (Tab moves between them, as between links); for views inside one page
 * use `Tabs`.
 */
export function TabLinks({
  label,
  items,
  exact = true,
  size = "medium",
  className,
}: {
  /** The navigation's name for screen readers. */
  label: string;
  items: readonly TabLinkItem[];
  /** Current only on its own address (default), or also on the pages below it. */
  exact?: boolean;
  size?: "medium" | "small";
  /** Further classes for the place it sits in (layout only). */
  className?: string | undefined;
}) {
  const classes = ["tabs", size === "small" ? "tabs--small" : null, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <nav className={classes} aria-label={label}>
      {items.map((item) => (
        <Link
          key={item.key}
          to={item.to}
          params={item.params ?? {}}
          className="tabs__tab"
          activeOptions={{ exact, includeSearch: false }}
        >
          {item.label}
          {item.count === undefined ? null : (
            <>
              {" "}
              <span className="tabs__count">{item.count}</span>
            </>
          )}
        </Link>
      ))}
    </nav>
  );
}

/** The panel of the chosen tab of a `Tabs` with the same `idBase`. */
export function TabPanel({
  idBase,
  value,
  children,
}: {
  idBase: string;
  value: string;
  children: ReactNode;
}) {
  return (
    <div role="tabpanel" id={panelId(idBase)} aria-labelledby={tabId(idBase, value)}>
      {children}
    </div>
  );
}

/**
 * Scrolls a row that scrolls sideways just enough to show the tab whole; a row that fits, or a
 * tab already in view, stays as it is. Only the row moves, never the page.
 */
export function revealInRow(list: HTMLElement, tab: HTMLElement): void {
  if (list.scrollWidth <= list.clientWidth) {
    return;
  }
  const row = list.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  if (box.left < row.left) {
    list.scrollLeft -= row.left - box.left;
  } else if (box.right > row.right) {
    list.scrollLeft += box.right - row.right;
  }
}

function tabId(idBase: string, key: string): string {
  return `${idBase}-${key}-tab`;
}

function panelId(idBase: string): string {
  return `${idBase}-panel`;
}
