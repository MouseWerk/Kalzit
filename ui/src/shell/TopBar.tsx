import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { Icon } from "../components/Icon";
import { ToolbarMenu, type ToolbarMenuEntry } from "../components/ToolbarMenu";
import { REPOSITORY_URL } from "../help/docs";
import { HANDBOOK_START, handbookLocation, useHandbookEnabled } from "../help/handbook";
import { useI18n } from "../i18n/i18n";
import { useOrgPermissions } from "../org/useOrg";
import { Keys } from "../shortcuts/Keys";
import { shortcutAria, shortcutText } from "../shortcuts/registry";
import { setOverlay } from "./overlay";
import { useHeightVar } from "./useHeightVar";
import "./shellUx.css";

interface TopBarProps {
  /** The sidebar toggle shows while the sidebar is a column. */
  wide: boolean;
  rail: boolean;
  sidebarId: string;
  onToggleSidebar: () => void;
  /** Receives the element the page's breadcrumbs are drawn into. */
  crumbSlot: (element: HTMLElement | null) => void;
  /** A field before the search, such as the folded server-admin band. */
  lead?: ReactNode;
}

/**
 * The bar on top of every page: the sidebar toggle and the page's trail on the left; on the
 * right the search (it opens the command palette, also with / or Ctrl+K), a New menu with what
 * the person may create, and Help. On a phone the search is an icon button.
 */
export function TopBar({ wide, rail, sidebarId, onToggleSidebar, crumbSlot, lead }: TopBarProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const permissions = useOrgPermissions();
  const handbook = useHandbookEnabled();
  // The bar stays at the top while the page scrolls; what sticks below it starts at its height.
  const barRef = useRef<HTMLDivElement>(null);
  useHeightVar(barRef, "--top-bar-height");

  const create: ToolbarMenuEntry[] = [];
  if (permissions.has("dashboards:write")) {
    create.push({
      key: "dashboard",
      label: t("shell.top.newDashboard"),
      icon: "dashboards",
      onSelect: () => void navigate({ to: "/dashboards", search: { create: "dashboard" } }),
    });
  }
  if (permissions.has("folders:write")) {
    create.push({
      key: "folder",
      label: t("shell.top.newFolder"),
      icon: "folder",
      onSelect: () => void navigate({ to: "/dashboards", search: { create: "folder" } }),
    });
  }
  if (permissions.has("dashboards:write")) {
    create.push({
      key: "import",
      label: t("shell.top.import"),
      icon: "download",
      onSelect: () => void navigate({ to: "/dashboards", search: { create: "import" } }),
    });
  }
  if (permissions.has("datasources:write")) {
    create.push({
      key: "datasource",
      label: t("shell.top.newDatasource"),
      icon: "dataSources",
      onSelect: () => void navigate({ to: "/data-sources/new", search: {} }),
    });
  }

  // Help: the built-in handbook, the shortcuts and, as the one link outside, the repository. With
  // the handbook turned off (Settings > Appearance and brand) only the shortcuts stay (decision 8).
  const help: ToolbarMenuEntry[] = [];
  if (handbook) {
    help.push({
      key: "handbook",
      label: t("shell.top.handbook"),
      icon: "documents",
      onSelect: () => void navigate(handbookLocation(HANDBOOK_START)),
    });
  }
  help.push({
    key: "shortcuts",
    label: t("shell.top.shortcuts"),
    icon: "keyboard",
    shortcut: "help.toggle",
    onSelect: () => setOverlay("shortcuts"),
  });
  if (handbook) {
    help.push({
      key: "github",
      label: t("shell.top.github"),
      icon: "external",
      onSelect: () => {
        window.open(REPOSITORY_URL, "_blank", "noopener,noreferrer");
      },
    });
  }

  return (
    <div ref={barRef} className="shell__header top-bar" data-sticky-bar="">
      {wide ? (
        <button
          type="button"
          className="shell__toggle"
          aria-label={t("nav.sidebar")}
          aria-expanded={!rail}
          aria-controls={sidebarId}
          aria-keyshortcuts={shortcutAria("sidebar.toggle")}
          title={t("nav.sidebarHint", {
            shortcut: shortcutText("sidebar.toggle"),
            focus: shortcutText("sidebar.focus"),
          })}
          onClick={onToggleSidebar}
        >
          <Icon name="sidebar" />
        </button>
      ) : null}
      <div ref={crumbSlot} className="shell__crumbs" />
      <div className="top-bar__tools">
        {lead}
        {/* No tooltip: the button already shows its name and keys; a tip below it only
            covered the page's toolbar. The second key ("/") stays in aria-keyshortcuts. */}
        <button
          type="button"
          className="top-bar__search"
          aria-keyshortcuts={shortcutAria("palette.open")}
          onClick={() => setOverlay("palette")}
        >
          <Icon name="search" />
          <span className="top-bar__search-label">{t("shell.top.searchPlaceholder")}</span>
          <span className="top-bar__search-key" aria-hidden="true">
            <Keys id="palette.key" />
          </span>
        </button>
        {create.length === 0 ? null : (
          <ToolbarMenu
            label={t("shell.top.new")}
            icon="plus"
            text={<Icon name="chevronDown" className="top-bar__caret" />}
            className="top-bar__new"
            entries={create}
          />
        )}
        <ToolbarMenu label={t("shell.top.help")} icon="help" entries={help} />
      </div>
    </div>
  );
}
