import { Link, Navigate, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Breadcrumbs, type Crumb } from "../../components/Breadcrumbs";
import { EmptyState } from "../../components/EmptyState";
import { Icon } from "../../components/Icon";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Select } from "../../components/Select";
import {
  loadAllLanguages,
  type MessageKey,
  type Translate,
  useI18n,
  useLoadedCatalogs,
} from "../../i18n/i18n";
import { isComposingKey } from "../../lib/ime";
import { revealInside } from "../../lib/revealInside";
import { readPreference, writePreference } from "../../lib/storage";
import { useCurrentOrg, useOrgPermissions } from "../../org/useOrg";
import { useCrumbTitle } from "../../shell/crumbTitle";
import { canOpenAdministration } from "../admin/visibility";
import {
  FRAME_SECTIONS,
  type FrameSection,
  framePath,
  frameSectionAt,
  type Level,
  levelAt,
  mayOpen,
  settingsSectionPath,
  visibleSections,
} from "./frame";
import { buildIndex, type SearchEntry, search } from "./search";
import { SECTIONS, type SectionDef, type SettingsAccess } from "./sections";
import "./settings.css";

export function useSettingsAccess(): SettingsAccess {
  const permissions = useOrgPermissions();
  const org = useCurrentOrg();
  return { permissions, orgId: org?.id };
}

/** A settings section's name as the search lists it: the organization's carries its name. */
export function sectionLabel(
  t: Translate,
  section: SectionDef,
  orgName: string | undefined,
): string {
  if (section.id === "organization" && orgName !== undefined) {
    return t("settings.section.organization.label", { name: orgName });
  }
  return t(section.label);
}

type AdminLevel = Exclude<Level, "account">;

/** The section of each level opened last, so the switch and "Verwaltung" return to it. */
const LAST_KEY = "kalzit.settings.last.";
const LAST_LEVEL_KEY = "kalzit.settings.lastLevel";

function remembered(level: AdminLevel, access: SettingsAccess): FrameSection | undefined {
  const slug = readPreference(`${LAST_KEY}${level}`);
  const sections = visibleSections(level, access);
  return sections.find((section) => section.slug === slug) ?? sections[0];
}

/** Where Verwaltung, or one of its levels, opens: the section used last, else the first. */
function startOf(level: AdminLevel | undefined, access: SettingsAccess): string | undefined {
  const last = readPreference(LAST_LEVEL_KEY);
  const order: AdminLevel[] =
    level !== undefined ? [level] : last === "server" ? ["server", "org"] : ["org", "server"];
  for (const candidate of order) {
    const section = remembered(candidate, access);
    if (section !== undefined) {
      return framePath(section);
    }
  }
  return undefined;
}

/** The levels of Verwaltung the person sees, in the switch's order. */
function adminLevels(access: SettingsAccess): AdminLevel[] {
  if (!canOpenAdministration(access.permissions)) {
    return [];
  }
  return (["org", "server"] as const).filter((level) => visibleSections(level, access).length > 0);
}

/** Verwaltung: the organization and the server, one level at a time. */
export function AdminFrame() {
  return <SettingsFrame place="admin" />;
}

/** Konto: the person's own settings. */
export function AccountFrame() {
  return <SettingsFrame place="account" />;
}

/**
 * The frame of both places (board SettingsRedesign2, frames 3 and 5): the section list with its
 * groups next to the main navigation, the level switch and the search above it, and the section
 * in one column in the middle of the space (44rem for settings, 72rem for lists, D10). Each
 * section has its own address; the list shows only what the person may open.
 */
function SettingsFrame({ place }: { place: "admin" | "account" }) {
  const { t } = useI18n();
  const access = useSettingsAccess();
  const { permissions } = access;
  const org = useCurrentOrg();
  const { pathname } = useLocation();
  const current = frameSectionAt(pathname);
  const administrator = canOpenAdministration(permissions);
  const levelsShown = (place === "account" ? ["account"] : adminLevels(access)).join(" ");
  const wanted = place === "account" ? "account" : levelAt(pathname);
  const levels = useMemo(
    () => (levelsShown === "" ? [] : (levelsShown.split(" ") as Level[])),
    [levelsShown],
  );
  const level = wanted !== undefined && levels.includes(wanted) ? wanted : levels[0];
  // Kept as the same arrays while the same sections show: the shell draws the page again for
  // reasons of its own, and the list need not follow when nothing in it changed.
  const sectionsShown =
    level === undefined
      ? ""
      : visibleSections(level, access)
          .map((section) => section.slug)
          .join(" ");
  const sections = useMemo(() => {
    const slugs = new Set(sectionsShown.split(" "));
    return FRAME_SECTIONS.filter((section) => section.level === level && slugs.has(section.slug));
  }, [level, sectionsShown]);

  // The section opened last on each level, for the switch and the next visit.
  const opened = current !== undefined && permissions.loaded && current.visible(access);
  useEffect(() => {
    if (!opened || current === undefined || current.level === "account") {
      return;
    }
    writePreference(`${LAST_KEY}${current.level}`, current.slug);
    writePreference(LAST_LEVEL_KEY, current.level);
  }, [opened, current]);

  // Members and Teams have read pages outside the administration for everyone else (board
  // Access084, D6): a link into the administration leads there instead of to "No access".
  if (place === "admin" && permissions.loaded && !administrator) {
    const read = readPageOf(pathname);
    if (read !== null) {
      return read;
    }
  }

  let body: ReactNode = null;
  if (!permissions.loaded) {
    // Nothing until the permissions are known, so a permitted person never sees "No access".
  } else if (
    place === "admin" &&
    !administrator &&
    !(current !== undefined && mayOpen(current, access))
  ) {
    body = (
      <EmptyState icon="lock" title={t("admin.forbidden.title")}>
        {t("admin.forbidden.text")}
      </EmptyState>
    );
  } else {
    body = <Outlet />;
  }

  return (
    <>
      <FrameCrumbs place={place} level={level} current={current} orgName={org?.name} />
      <div className="settings" data-nav={sections.length === 0 ? "none" : undefined}>
        {sections.length === 0 || level === undefined ? null : (
          <SectionList
            place={place}
            level={level}
            levels={levels}
            sections={sections}
            current={current}
            orgName={org?.name}
          />
        )}
        <div className="settings-main">
          <div className="settings-column" data-width={current?.width ?? "settings"}>
            {body}
          </div>
        </div>
      </div>
    </>
  );
}

/** The name of a level: the organization's own name, or Server. */
function levelName(t: Translate, level: Level, orgName: string | undefined): string {
  if (level === "org") {
    return orgName ?? t("settings.frame.level.org");
  }
  return level === "server" ? t("settings.frame.level.server") : t("settings.frame.account");
}

function SectionList({
  place,
  level,
  levels,
  sections,
  current,
  orgName,
}: {
  place: "admin" | "account";
  level: Level;
  levels: readonly Level[];
  sections: readonly FrameSection[];
  current: FrameSection | undefined;
  orgName: string | undefined;
}) {
  const { t } = useI18n();
  const access = useSettingsAccess();
  const navigate = useNavigate();
  const listRef = useRef<HTMLUListElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const currentPath = current === undefined ? undefined : framePath(current);
  const shown = sections.map((section) => section.slug).join(" ");

  // The list scrolls on its own below the switch and the search (D4); the current entry stays in
  // view. Again once the permissions have arrived, since they add the sections above it.
  useEffect(() => {
    if (shown === "" || currentPath === undefined) return;
    const nav = navRef.current;
    if (nav === null) return;
    // Compared, not put into a selector: the address may hold quotes.
    const link = [...nav.querySelectorAll<HTMLElement>(".settings-nav__list [data-section]")].find(
      (entry) => entry.dataset.section === currentPath,
    );
    if (link !== undefined) {
      revealInside(nav, link);
    }
  }, [currentPath, shown]);

  function onListKey(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const links = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>("a") ?? [])];
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (index === -1) {
      return;
    }
    event.preventDefault();
    const next =
      links[(index + (event.key === "ArrowDown" ? 1 : -1) + links.length) % links.length];
    next?.focus();
  }

  function switchTo(next: AdminLevel) {
    const target = startOf(next, access);
    if (target !== undefined) {
      void navigate({ to: target as "/" });
    }
  }

  // Consecutive sections of one group under its small heading; the account has no groups.
  const groups: { group: MessageKey | undefined; sections: FrameSection[] }[] = [];
  for (const section of sections) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.group === section.group) {
      last.sections.push(section);
    } else {
      groups.push({ group: section.group, sections: [section] });
    }
  }

  return (
    <nav
      className="settings-nav"
      aria-label={t(place === "account" ? "settings.frame.accountNav" : "settings.frame.adminNav")}
      ref={navRef}
    >
      <div className="settings-nav__top">
        {place === "admin" ? (
          levels.length > 1 ? (
            <div className="settings-nav__levels">
              <SegmentedControl<AdminLevel>
                label={t("settings.frame.level.label")}
                value={level as AdminLevel}
                options={[
                  { value: "org", label: t("settings.frame.level.org") },
                  { value: "server", label: t("settings.frame.level.server") },
                ]}
                onChange={switchTo}
              />
            </div>
          ) : (
            // Who sees one level only sees its name, not a switch (board #441, frame 7).
            <p className="settings-nav__level truncate" title={levelName(t, level, orgName)}>
              {levelName(t, level, orgName)}
            </p>
          )
        ) : null}
        <SettingsSearch access={access} orgName={orgName} />
        <label className="settings-nav__select field">
          <span className="field__label">{t("settings.sectionSelect")}</span>
          <Select value={currentPath ?? ""} onChange={(next) => void navigate({ to: next as "/" })}>
            {currentPath === undefined ? <option value="" /> : null}
            {groups.map(({ group, sections: inGroup }) => {
              const options = inGroup.map((section) => (
                <option key={section.slug} value={framePath(section)}>
                  {t(section.label)}
                </option>
              ));
              return group === undefined ? (
                options
              ) : (
                <optgroup key={group} label={t(group)}>
                  {options}
                </optgroup>
              );
            })}
          </Select>
        </label>
      </div>
      <ul className="settings-nav__list" ref={listRef} onKeyDown={onListKey}>
        {groups.map(({ group, sections: inGroup }, index) => {
          const headingId = `settings-group-${level}-${index}`;
          const links = inGroup.map((section) => {
            const path = framePath(section);
            return (
              <li key={section.slug}>
                <Link
                  to={path as "/"}
                  className="settings-nav__link"
                  data-section={path}
                  aria-current={path === currentPath ? "page" : undefined}
                >
                  <span className="truncate" title={t(section.label)}>
                    {t(section.label)}
                  </span>
                </Link>
              </li>
            );
          });
          return group === undefined ? (
            <li key="sections" className="settings-nav__group">
              <ul>{links}</ul>
            </li>
          ) : (
            <li key={group} className="settings-nav__group">
              <span className="settings-nav__heading" id={headingId}>
                {t(group)}
              </span>
              <ul aria-labelledby={headingId}>{links}</ul>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The read page in place of an administration page for Members or Teams, else null. */
function readPageOf(pathname: string) {
  if (pathname === "/admin/org/members") {
    return <Navigate to="/members" replace />;
  }
  if (pathname === "/admin/org/teams") {
    return <Navigate to="/teams" replace />;
  }
  const team = /^\/admin\/org\/teams\/([^/]+)$/.exec(pathname)?.[1];
  return team === undefined ? null : (
    <Navigate to="/teams/$teamId" params={{ teamId: decodeURIComponent(team) }} replace />
  );
}

/**
 * Where the page lies: Verwaltung, the level (the organization's name or Server), the section and
 * a page below it (one team); Konto and the section. A section the person may not open is not
 * named.
 */
function FrameCrumbs({
  place,
  level,
  current,
  orgName,
}: {
  place: "admin" | "account";
  level: Level | undefined;
  current: FrameSection | undefined;
  orgName: string | undefined;
}) {
  const { t } = useI18n();
  const access = useSettingsAccess();
  const { pathname } = useLocation();
  const page = useCrumbTitle();
  const crumbs: Crumb[] = [
    place === "account"
      ? { label: t("settings.frame.account"), link: { to: "/account" } }
      : { label: t("admin.title"), link: { to: "/admin" } },
  ];
  const named =
    current !== undefined && access.permissions.loaded && mayOpen(current, access)
      ? current
      : undefined;
  if (place === "admin" && named !== undefined && level === named.level) {
    crumbs.push({
      label: levelName(t, named.level, orgName),
      link: { to: `/admin/${named.level}` as "/" },
    });
  }
  if (named !== undefined) {
    const path = framePath(named);
    if (pathname === path) {
      crumbs.push({ label: t(named.label) });
    } else {
      crumbs.push(
        { label: t(named.label), link: { to: path as "/" } },
        { label: page ?? t("shell.breadcrumbs.detail") },
      );
    }
  }
  // The place alone is the current page when nothing else is named.
  if (crumbs.length === 1) {
    const [only] = crumbs;
    return <Breadcrumbs crumbs={only === undefined ? [] : [{ label: only.label }]} />;
  }
  return <Breadcrumbs crumbs={crumbs} />;
}

/**
 * `/admin`, `/admin/org` and `/admin/server`: the section used last on the level, else its first
 * (board #441, decision 2). Someone who may open the administration but none of its sections
 * is told so.
 */
export function AdminStart() {
  const { t } = useI18n();
  const access = useSettingsAccess();
  const { pathname } = useLocation();
  if (!access.permissions.loaded) {
    return null;
  }
  const level = levelAt(pathname);
  const target = startOf(level === "account" ? undefined : level, access);
  if (target === undefined) {
    return (
      <EmptyState icon="lock" title={t("admin.overview.emptyTitle")}>
        {t("admin.overview.emptyText")}
      </EmptyState>
    );
  }
  return <Navigate to={target as "/"} replace />;
}

/** `/account`: Profile and language. */
export function AccountStart() {
  return <Navigate to="/account/$section" params={{ section: "profile" }} replace />;
}

/**
 * `/settings`, the start of the earlier settings page: Verwaltung for who may open it, else the
 * account.
 */
export function LegacySettingsStart() {
  const permissions = useOrgPermissions();
  if (!permissions.loaded) {
    return null;
  }
  return canOpenAdministration(permissions) ? (
    <Navigate to="/admin" replace />
  ) : (
    <Navigate to="/account/$section" params={{ section: "profile" }} replace />
  );
}

/**
 * The search field with its results as a list box: arrows move, Enter opens the setting (its
 * section, scrolled to the row, which is marked for a moment), Escape clears. It finds settings
 * of the account, the organization and the server, as far as the person may open them.
 */
function SettingsSearch({
  access,
  orgName,
}: {
  access: SettingsAccess;
  orgName: string | undefined;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // The search finds a setting by its words in both languages; the one not shown loads here,
  // and the index is built again once it arrives.
  const texts = useLoadedCatalogs();
  useEffect(() => {
    loadAllLanguages().catch(() => undefined);
  }, []);
  const open = query.trim() !== "";
  // Built only while something is typed: the list sits next to every section, also the long
  // lists, and a render of the frame should not pay for the index of all settings.
  const results = open ? search(buildIndex(SECTIONS, access, texts), query) : [];

  function go(entry: SearchEntry) {
    const path = entry.page ?? settingsSectionPath(entry.sectionId, access);
    setQuery("");
    if (path === undefined) {
      return;
    }
    void navigate({ to: path as "/", ...(entry.rowId === "" ? {} : { hash: entry.rowId }) });
  }

  function label(entry: SearchEntry): string {
    if (entry.title === "settings.section.organization.labelPlain" && orgName !== undefined) {
      return t("settings.section.organization.label", { name: orgName });
    }
    return t(entry.title);
  }

  return (
    <div className="settings-search">
      <label className="settings-search__field">
        <Icon name="search" />
        <span className="visually-hidden">{t("settings.search.label")}</span>
        <input
          type="search"
          className="settings-search__input"
          placeholder={t("settings.search.placeholder")}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-results`}
          aria-autocomplete="list"
          aria-activedescendant={open && results.length > 0 ? `${id}-option-${active}` : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && results.length > 0) {
              event.preventDefault();
              setActive((active + 1) % results.length);
            } else if (event.key === "ArrowUp" && results.length > 0) {
              event.preventDefault();
              setActive((active - 1 + results.length) % results.length);
            } else if (event.key === "Enter" && !isComposingKey(event)) {
              const entry = results[active];
              if (entry !== undefined) {
                event.preventDefault();
                go(entry);
              }
            } else if (event.key === "Escape" && query !== "" && !isComposingKey(event)) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
          }}
        />
      </label>
      <div className="settings-search__popup" hidden={!open}>
        <div
          id={`${id}-results`}
          role="listbox"
          aria-label={t("settings.search.results")}
          className="settings-search__results"
        >
          {results.map((entry, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the search field handles the keys (combobox)
            <div
              key={`${entry.sectionId}#${entry.rowId}`}
              id={`${id}-option-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              className="settings-search__result"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => go(entry)}
            >
              <span className="settings-search__title">{label(entry)}</span>
              {entry.rowId === "" ? null : (
                <span className="settings-search__section">
                  {entry.section === "settings.section.organization.labelPlain" &&
                  orgName !== undefined
                    ? t("settings.section.organization.label", { name: orgName })
                    : t(entry.section)}
                </span>
              )}
            </div>
          ))}
        </div>
        <div className="live-region" role="status">
          {open && results.length === 0 ? (
            <p className="settings-search__none">
              {t("settings.search.none", { query: query.trim() })}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
