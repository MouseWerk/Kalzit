import type { KeyboardEvent, ReactNode } from "react";

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
}

/**
 * A tab set: one row of tabs that switch the panel below (`TabPanel`). The chosen tab has a quiet
 * neutral tint and a stronger weight, never an accent line. The arrow keys, Home and End move
 * between the tabs and choose at once; Tab goes on into the panel.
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
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={move}>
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

function tabId(idBase: string, key: string): string {
  return `${idBase}-${key}-tab`;
}

function panelId(idBase: string): string {
  return `${idBase}-panel`;
}
