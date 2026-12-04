import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useFloatingMenu } from "../shell/useFloatingMenu";
import { useMenuButton } from "../shell/useMenuButton";
import type { ShortcutId } from "../shortcuts/registry";
import { buttonClass } from "./Button";
import { Icon, type IconName } from "./Icon";
import { type ShortcutKeys, WithTooltip } from "./IconButton";
import { Menu, MenuHeading, MenuItem, MenuSeparator } from "./Menu";
import "../shell/shellUx.css";
import "./iconButton.css";

/** One entry of a toolbar menu. */
export type ToolbarMenuEntry =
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
      /** The registry's shortcut that does the same: its keys at the end of the item. */
      shortcut?: ShortcutId | undefined;
      /** A quiet word at the end of the item instead of keys: what a disabled entry needs. */
      note?: string | undefined;
    }
  | { kind: "radio"; key: string; label: string; checked: boolean; onSelect: () => void }
  | { kind: "checkbox"; key: string; label: string; checked: boolean; onSelect: () => void }
  | { kind: "separator"; key: string }
  | { kind: "heading"; key: string; label: string };

interface ToolbarMenuProps {
  /** The button's accessible name and tooltip. */
  label: string;
  icon: IconName;
  /** Text next to the icon, as on the refresh interval button. */
  text?: ReactNode;
  entries: readonly ToolbarMenuEntry[];
  shortcut?: ShortcutKeys | undefined;
  className?: string | undefined;
  /**
   * `button`: a secondary button showing `text` (the visible name) and a chevron, without a
   * tooltip, for menus a page header or toolbar names in words ("Import", "Sort: Name").
   */
  appearance?: "icon" | "button" | undefined;
}

/**
 * A quiet icon button that opens a menu, after the menu button pattern: arrow keys, Home and End
 * move, Escape and Tab close, focus returns to the button after a choice. The menu is drawn in
 * the window under the button (above it near the bottom edge), so a toolbar that wraps or
 * scrolls never clips it. It is portaled to the end of the page's main landmark when the button
 * sits in it (else to the end of the body), so its content stays inside a landmark.
 */
export function ToolbarMenu({
  label,
  icon,
  text,
  entries,
  shortcut,
  className,
  appearance = "icon",
}: ToolbarMenuProps) {
  const menu = useMenuButton();
  const { open, anchorRef, buttonRef, menuRef, menuId, closeMenu } = menu;
  const onMenuKeyDown = useFloatingMenu(menu);
  // Where the menu is drawn, taken from the button in the event that opens it.
  const [host, setHost] = useState<Element | null>(null);
  const pickHost = (button: HTMLElement) => setHost(button.closest("main") ?? document.body);

  const look =
    appearance === "button"
      ? buttonClass({ variant: "secondary", className: "toolbar-menu__button" })
      : buttonClass({ variant: "ghost", className: "icon-button" });
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className={className === undefined ? look : `${look} ${className}`}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      aria-label={label}
      onClick={(event) => {
        pickHost(event.currentTarget);
        menu.toggle();
      }}
      onKeyDown={(event) => {
        pickHost(event.currentTarget);
        menu.onButtonKeyDown(event);
      }}
    >
      {appearance === "button" ? (
        <>
          {text}
          <Icon name="chevronDown" />
        </>
      ) : (
        <>
          <Icon name={icon} />
          {text === undefined ? null : <span className="icon-button__text">{text}</span>}
        </>
      )}
    </button>
  );

  return (
    <div className="menu-anchor toolbar-menu" ref={anchorRef}>
      {appearance === "button" ? (
        button
      ) : (
        <WithTooltip label={label} shortcut={shortcut}>
          {button}
        </WithTooltip>
      )}
      {open
        ? createPortal(
            <Menu
              ref={menuRef}
              id={menuId}
              label={label}
              className="toolbar-menu__list"
              onKeyDown={onMenuKeyDown}
            >
              {entries.map((entry) => {
                switch (entry.kind) {
                  case "separator":
                    return <MenuSeparator key={entry.key} />;
                  case "heading":
                    return <MenuHeading key={entry.key}>{entry.label}</MenuHeading>;
                  case "radio":
                  case "checkbox":
                    return (
                      <MenuItem
                        key={entry.key}
                        kind={entry.kind}
                        checked={entry.checked}
                        label={entry.label}
                        onSelect={() => {
                          closeMenu(true);
                          entry.onSelect();
                        }}
                      />
                    );
                  default:
                    return (
                      <MenuItem
                        key={entry.key}
                        label={entry.label}
                        description={entry.description}
                        icon={entry.icon}
                        danger={entry.danger}
                        disabled={entry.disabled}
                        shortcut={entry.shortcut}
                        note={entry.note}
                        onSelect={() => {
                          closeMenu(true);
                          entry.onSelect();
                        }}
                      />
                    );
                }
              })}
            </Menu>,
            host ?? document.body,
          )
        : null}
    </div>
  );
}
