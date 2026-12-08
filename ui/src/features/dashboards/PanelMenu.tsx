import {
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { MenuEntries, type MenuEntry } from "../../components/Menu";
import { endAlignedLeft, tokenPx } from "../../components/menuPlacement";
import { useI18n } from "../../i18n/i18n";
import { useMenuButton } from "../../shell/useMenuButton";
import "./dashboardTools.css";

/**
 * A panel's actions behind one icon button (docs/design/feel.md section 6), so narrow panels
 * keep a one-line title bar. The menu is drawn on top of the page, outside the card, which clips
 * its content; it follows the menu button pattern of the account menu (arrow keys, Home, End,
 * first letters, Escape and Tab close, focus returns to the button).
 */
export function PanelMenu({
  title,
  entries,
  onOpen,
  buttonRef: outerButtonRef,
}: {
  title: string;
  /** The same list a right click on the panel shows (board ContextMenus086, D2). */
  entries: readonly MenuEntry[];
  /** The menu button, for the focus to come back to after the panel's context menu. */
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  /** Called as the menu opens (edit mode selects the panel whose menu it is). */
  onOpen?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const menu = useMenuButton(onOpen === undefined ? {} : { onOpen });
  const { open, anchorRef, buttonRef, menuRef, menuId, closeMenu } = menu;
  // Where the button stood when the menu was placed at it.
  const placedAt = useRef<DOMRect | null>(null);

  // Placed under the button, its right edge on the button's, in the window. A button low in the
  // window gets its menu above it, where there is more room: an entry below the window's edge
  // could not be reached, since scrolling closes the menu.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    const list = menuRef.current;
    if (!open || button === null || list === null) {
      return;
    }
    const box = button.getBoundingClientRect();
    placedAt.current = box;
    const gap = Number.parseFloat(getComputedStyle(list).marginTop) || 0;
    // Measured without the limit of an earlier placement.
    list.style.removeProperty("--menu-max");
    const needed = list.offsetHeight + gap;
    const below = window.innerHeight - box.bottom;
    const above = needed > below && box.top > below;
    if (above) {
      // Never over its button: at most the room above it, where it scrolls in itself.
      const room = Math.max(0, box.top - 2 * gap);
      const height = Math.min(list.offsetHeight, room);
      list.style.setProperty("--menu-max", `${room}px`);
      list.style.setProperty("--menu-top", `${box.top - height - 2 * gap}px`);
    } else {
      list.style.setProperty("--menu-top", `${box.bottom}px`);
    }
    // Its right edge on the button's, moved right when a button near the left edge (a narrow
    // panel at the left) would push it out of the window.
    const viewWidth = document.documentElement.clientWidth || window.innerWidth;
    const left = endAlignedLeft(box.right, list.offsetWidth, viewWidth, tokenPx(list, "--space-3"));
    list.style.setProperty("--menu-left", `${left}px`);
  }, [open, buttonRef, menuRef]);

  // The menu stands in the window, at its button: scrolling the page or resizing closes it
  // rather than leave it behind. Scrolling inside the menu itself (a long menu in a low window)
  // is not that, and neither is a scroll event that leaves the button where it was (the one that
  // brought the button into view can arrive a frame after the menu opened).
  useEffect(() => {
    if (!open) {
      return;
    }
    const close = () => closeMenu(false);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target) === true) {
        return;
      }
      const start = placedAt.current;
      const now = buttonRef.current?.getBoundingClientRect();
      if (
        start !== null &&
        now !== undefined &&
        Math.abs(now.top - start.top) < 1 &&
        Math.abs(now.left - start.left) < 1
      ) {
        return;
      }
      close();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open, closeMenu, menuRef, buttonRef]);

  // Tab leaves the menu back at its button (the menu is drawn at the end of the page, so the
  // browser would otherwise move on from there).
  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    menu.onMenuKeyDown(event);
  }

  // Clicks in the menu are the menu's: they neither start a panel drag nor count as outside.
  const keep = (event: PointerEvent) => {
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
  };

  return (
    <div className="menu-anchor panel-menu__anchor" ref={anchorRef}>
      <button
        ref={(element) => {
          buttonRef.current = element;
          if (typeof outerButtonRef === "function") {
            outerButtonRef(element);
          } else if (outerButtonRef !== undefined && outerButtonRef !== null) {
            outerButtonRef.current = element;
          }
        }}
        type="button"
        className="button button--ghost button--small panel-menu__button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t("dashboards.panel.menuNamed", { title })}
        title={t("dashboards.panel.menu")}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={menu.toggle}
        onKeyDown={menu.onButtonKeyDown}
      >
        <Icon name="more" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={t("dashboards.panel.menuNamed", { title })}
              className="menu panel-menu"
              onKeyDown={onMenuKeyDown}
              onPointerDown={keep}
            >
              <MenuEntries entries={entries} onChosen={closeMenu} />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
