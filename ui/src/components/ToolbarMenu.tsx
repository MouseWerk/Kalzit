import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useFloatingMenu } from "../shell/useFloatingMenu";
import { useMenuButton } from "../shell/useMenuButton";
import { Keys } from "../shortcuts/Keys";
import { type ShortcutId, shortcutProps } from "../shortcuts/registry";
import { Icon, type IconName } from "./Icon";
import { type ShortcutKeys, WithTooltip } from "./IconButton";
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

  const base =
    appearance === "button"
      ? "button button--secondary toolbar-menu__button"
      : "button button--ghost icon-button";
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className={className === undefined ? base : `${base} ${className}`}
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
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={label}
              className="menu toolbar-menu__list"
              onKeyDown={onMenuKeyDown}
            >
              {entries.map((entry) => {
                switch (entry.kind) {
                  case "separator":
                    return <hr key={entry.key} className="toolbar-menu__separator" />;
                  case "heading":
                    return (
                      <div key={entry.key} className="menu__label" role="presentation">
                        {entry.label}
                      </div>
                    );
                  case "radio":
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        role="menuitemradio"
                        aria-checked={entry.checked}
                        className="menu__item"
                        onClick={() => {
                          closeMenu(true);
                          entry.onSelect();
                        }}
                      >
                        <span className="toolbar-menu__check" aria-hidden="true">
                          {entry.checked ? <Icon name="check" /> : null}
                        </span>
                        {entry.label}
                      </button>
                    );
                  case "checkbox":
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={entry.checked}
                        className="menu__item"
                        onClick={() => {
                          closeMenu(true);
                          entry.onSelect();
                        }}
                      >
                        <span className="toolbar-menu__check" aria-hidden="true">
                          {entry.checked ? <Icon name="check" /> : null}
                        </span>
                        {entry.label}
                      </button>
                    );
                  default:
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        role="menuitem"
                        className={
                          entry.danger === true
                            ? "menu__item toolbar-menu__item--danger"
                            : "menu__item"
                        }
                        // aria-disabled, not disabled: the item stays in the arrow-key order,
                        // so its name and that it is unavailable are still announced.
                        aria-disabled={entry.disabled === true ? true : undefined}
                        {...(entry.shortcut === undefined ? {} : shortcutProps(entry.shortcut))}
                        onClick={() => {
                          if (entry.disabled === true) {
                            return;
                          }
                          closeMenu(true);
                          entry.onSelect();
                        }}
                      >
                        {entry.icon === undefined ? (
                          <span className="toolbar-menu__check" aria-hidden="true" />
                        ) : (
                          <Icon name={entry.icon} />
                        )}
                        <span className="toolbar-menu__label">
                          {entry.label}
                          {entry.description === undefined ? null : (
                            <span className="toolbar-menu__description">{entry.description}</span>
                          )}
                        </span>
                        {entry.shortcut === undefined ? null : (
                          <Keys id={entry.shortcut} className="toolbar-menu__key" />
                        )}
                        {entry.note === undefined ? null : (
                          <span className="toolbar-menu__key toolbar-menu__note">{entry.note}</span>
                        )}
                      </button>
                    );
                }
              })}
            </div>,
            host ?? document.body,
          )
        : null}
    </div>
  );
}
