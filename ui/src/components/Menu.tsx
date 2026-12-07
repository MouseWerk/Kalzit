import {
  type HTMLAttributes,
  type KeyboardEventHandler,
  type ReactNode,
  type Ref,
  useId,
} from "react";
import { Keys } from "../shortcuts/Keys";
import { type ShortcutId, shortcutProps } from "../shortcuts/registry";
import { Icon, type IconName } from "./Icon";

/**
 * Menus after the ARIA menu button pattern: a `Menu` (`role="menu"`) of `MenuItem`s, grouped
 * with `MenuGroup` and divided by `MenuSeparator`. The button that opens it, the arrow keys and
 * closing come from `useMenuButton` and `useFloatingMenu` (shell), or from `ToolbarMenu`, which
 * puts both together for toolbars, or from `ContextMenu`, which opens one at a point. The three
 * draw the same list of `MenuEntry`s with `MenuEntries`, so a panel's "…" and its right click
 * show one list.
 */

interface MenuProps extends Omit<HTMLAttributes<HTMLDivElement>, "className" | "role"> {
  /** The menu's accessible name, usually the name of the button that opens it. */
  label: string;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  /** Further classes for the place it opens in: fixed beside a toolbar button, or downwards. */
  className?: string | undefined;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export function Menu({ label, className, ref, children, ...rest }: MenuProps) {
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className={className === undefined ? "menu" : `menu ${className}`}
      data-layout="popup"
      {...rest}
    >
      {children}
    </div>
  );
}

/** The classes of a menu item, for an item that is a router link (`<Link className=…>`). */
export function menuItemClass(options: { danger?: boolean | undefined } = {}): string {
  return options.danger === true ? "menu__item toolbar-menu__item--danger" : "menu__item";
}

interface MenuItemContentProps {
  /** The icon before the label; items without one keep its slot, so labels line up. */
  icon?: IconName | undefined;
  /** For radio and checkbox items: whether the check shows in the icon's slot. */
  checked?: boolean | undefined;
  label: ReactNode;
  /** A second, quieter line under the label: what the item does. */
  description?: ReactNode;
  /** The registry's shortcut that does the same: its keys at the end of the item. */
  shortcut?: ShortcutId | undefined;
  /** A quiet word at the end of the item instead of keys: what a disabled item needs. */
  note?: ReactNode;
  /**
   * A name of any length (an organization, a team): cut to one line with an ellipsis, the whole
   * name as its tooltip.
   */
  truncate?: boolean | undefined;
}

/** What an item shows: the icon or check slot, the label and description, and its keys or note. */
export function MenuItemContent({
  icon,
  checked,
  label,
  description,
  shortcut,
  note,
  truncate = false,
}: MenuItemContentProps) {
  const slot = checked === true ? "check" : checked === false ? undefined : icon;
  return (
    <>
      <span className="toolbar-menu__check" aria-hidden="true">
        {slot === undefined ? null : <Icon name={slot} />}
      </span>
      <span
        className={truncate ? "toolbar-menu__label truncate" : "toolbar-menu__label"}
        title={truncate && typeof label === "string" ? label : undefined}
      >
        {label}
        {description === undefined || description === null ? null : (
          <span className="toolbar-menu__description">{description}</span>
        )}
      </span>
      {shortcut === undefined ? null : <Keys id={shortcut} className="toolbar-menu__key" />}
      {note === undefined || note === null ? null : (
        <span className="toolbar-menu__key toolbar-menu__note">{note}</span>
      )}
    </>
  );
}

export interface MenuItemProps extends Omit<MenuItemContentProps, "checked"> {
  /** `radio` and `checkbox` items carry `checked`; a radio item is one choice out of its group. */
  kind?: "action" | "radio" | "checkbox";
  checked?: boolean | undefined;
  onSelect: () => void;
  /** Deletes or discards: the label in the danger text color. */
  danger?: boolean | undefined;
  /**
   * Unavailable: it stays in the arrow-key order (`aria-disabled`), so its name and that it is
   * unavailable are still announced, but choosing it does nothing.
   */
  disabled?: boolean | undefined;
  /**
   * Why the item can do nothing right now: it is unavailable, with this as its tooltip (and so
   * its accessible description).
   */
  reason?: string | undefined;
  /** An accessible name other than the label, naming what it acts on ("Edit “Orders”"). */
  name?: string | undefined;
  /** The language of the label when it differs from the page (a language's own name). */
  lang?: string | undefined;
  ref?: Ref<HTMLButtonElement>;
}

export function MenuItem({
  kind = "action",
  checked,
  onSelect,
  danger = false,
  disabled = false,
  reason,
  name,
  lang,
  ref,
  ...content
}: MenuItemProps) {
  const off = disabled || reason !== undefined;
  const role =
    kind === "radio" ? "menuitemradio" : kind === "checkbox" ? "menuitemcheckbox" : "menuitem";
  const choice = kind !== "action";
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-checked is set only with the roles menuitemradio and menuitemcheckbox, which take it.
    <button
      ref={ref}
      type="button"
      role={role}
      // Only the arrow keys move between items; Tab leaves the menu.
      tabIndex={-1}
      className={menuItemClass({ danger })}
      lang={lang}
      aria-checked={choice ? checked === true : undefined}
      aria-disabled={off ? true : undefined}
      aria-label={name}
      title={reason}
      {...(content.shortcut === undefined ? {} : shortcutProps(content.shortcut))}
      onClick={() => {
        if (!off) {
          onSelect();
        }
      }}
    >
      <MenuItemContent {...content} checked={choice ? checked === true : undefined} />
    </button>
  );
}

export function MenuSeparator() {
  return <hr className="menu__separator" />;
}

/** A quiet heading over the items that follow, not itself an item. */
export function MenuHeading({ children }: { children: ReactNode }) {
  return (
    <div className="menu__label" role="presentation">
      {children}
    </div>
  );
}

/** Items that belong together under a label, such as the radio items of one choice. */
export function MenuGroup({
  labelId,
  label,
  children,
}: {
  labelId: string;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is not allowed inside role="menu"; the ARIA menu pattern groups radio items with role="group".
    <div role="group" aria-labelledby={labelId} className="menu__group">
      <div id={labelId} className="menu__label">
        {label}
      </div>
      {children}
    </div>
  );
}

/** Who or what the menu is about, above its items: a name and a quieter second line. */
export function MenuAccount({ name, detail }: { name: ReactNode; detail?: ReactNode }) {
  return (
    <div className="menu__account">
      <span className="menu__account-name">{name}</span>
      {detail === undefined || detail === null ? null : (
        <span className="menu__account-email">{detail}</span>
      )}
    </div>
  );
}

/** One entry of a menu: what `ToolbarMenu`, `ContextMenu` and a panel's "…" draw. */
export type MenuEntry =
  | {
      kind?: "action";
      key: string;
      label: string;
      /** A second, quieter line under the label: what the entry does. */
      description?: string | undefined;
      icon?: IconName | undefined;
      onSelect: () => void;
      /** Deletes or discards: the label in the danger text color. */
      danger?: boolean | undefined;
      disabled?: boolean | undefined;
      /** Why it can do nothing right now: unavailable, with this as its tooltip. */
      reason?: string | undefined;
      /** The registry's shortcut that does the same: its keys at the end of the item. */
      shortcut?: ShortcutId | undefined;
      /** A quiet word at the end of the item instead of keys: what a disabled entry needs. */
      note?: string | undefined;
      /** An accessible name other than the label, naming what it acts on. */
      name?: string | undefined;
    }
  | {
      kind: "radio" | "checkbox";
      key: string;
      label: string;
      checked: boolean;
      onSelect: () => void;
      shortcut?: ShortcutId | undefined;
      reason?: string | undefined;
    }
  /** A link (a data link of a panel): opens its address, in a new tab with `newTab`. */
  | {
      kind: "link";
      key: string;
      label: string;
      href: string;
      newTab?: boolean | undefined;
      icon?: IconName | undefined;
      name?: string | undefined;
    }
  | { kind: "separator"; key: string }
  | { kind: "heading"; key: string; label: string }
  /** Entries under a quiet heading, announced as a group (`role="group"`). */
  | { kind: "group"; key: string; label: string; entries: readonly MenuEntry[] };

/**
 * Draws a list of entries as menu items. `onChosen` runs before an entry's own action, with
 * whether the focus goes back to where the menu was opened from (not for a link, which leaves).
 */
export function MenuEntries({
  entries,
  onChosen,
}: {
  entries: readonly MenuEntry[];
  onChosen: (refocus: boolean) => void;
}) {
  const id = useId();
  return entries.map((entry) => (
    <Entry key={entry.key} entry={entry} id={id} onChosen={onChosen} />
  ));
}

function Entry({
  entry,
  id,
  onChosen,
}: {
  entry: MenuEntry;
  id: string;
  onChosen: (refocus: boolean) => void;
}) {
  switch (entry.kind) {
    case "separator":
      return <MenuSeparator />;
    case "heading":
      return <MenuHeading>{entry.label}</MenuHeading>;
    case "group":
      return (
        <MenuGroup labelId={`${id}-${entry.key}`} label={entry.label}>
          {entry.entries.map((inner) => (
            <Entry key={inner.key} entry={inner} id={id} onChosen={onChosen} />
          ))}
        </MenuGroup>
      );
    case "link":
      return (
        <a
          role="menuitem"
          tabIndex={-1}
          className={menuItemClass()}
          href={entry.href}
          aria-label={entry.name}
          onClick={() => onChosen(false)}
          {...(entry.newTab === true ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        >
          <MenuItemContent
            icon={entry.icon ?? (entry.newTab === true ? "external" : undefined)}
            label={entry.label}
          />
        </a>
      );
    case "radio":
    case "checkbox":
      return (
        <MenuItem
          kind={entry.kind}
          checked={entry.checked}
          label={entry.label}
          shortcut={entry.shortcut}
          reason={entry.reason}
          onSelect={() => {
            onChosen(true);
            entry.onSelect();
          }}
        />
      );
    default:
      return (
        <MenuItem
          label={entry.label}
          description={entry.description}
          icon={entry.icon}
          danger={entry.danger}
          disabled={entry.disabled}
          reason={entry.reason}
          shortcut={entry.shortcut}
          note={entry.note}
          name={entry.name}
          onSelect={() => {
            onChosen(true);
            entry.onSelect();
          }}
        />
      );
  }
}
