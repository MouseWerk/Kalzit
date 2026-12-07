import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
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
}: {
  /** The tab set's name for screen readers. */
  label: string;
  /** A unique prefix for the ids that tie each tab to its panel (`useId()`). */
  idBase: string;
  tabs: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  // The chosen tab in the row's view, also when it was chosen from outside (an address). Once
  // now and once in the next frame: a tab kept in the address changes the location, and the
  // router's scroll restoration then puts back where the row stood for the old address.
  useLayoutEffect(() => {
    const reveal = () => {
      const list = listRef.current;
      const tab = document.getElementById(tabId(idBase, value));
      if (list !== null && tab !== null && list.contains(tab)) {
        revealInRow(list, tab);
      }
    };
    reveal();
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [idBase, value]);
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((tab) => tab.key === value);
    let next: number | undefined;
    if (event.key === "ArrowRight") next = (at + 1) % tabs.length;
    if (event.key === "ArrowLeft") next = (at - 1 + tabs.length) % tabs.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = tabs.length - 1;
    const tab = next === undefined ? undefined : tabs[next];
    if (tab === undefined) {
      return;
    }
    event.preventDefault();
    onChange(tab.key);
    document.getElementById(tabId(idBase, tab.key))?.focus();
  }
  return (
    <div ref={listRef} className="tabs" role="tablist" aria-label={label} onKeyDown={move}>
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
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
        </button>
      ))}
    </div>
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
