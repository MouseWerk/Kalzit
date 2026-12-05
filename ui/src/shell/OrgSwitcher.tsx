import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, type LinkProps, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { Me } from "../api/auth";
import { BrandMark } from "../appearance/BrandMark";
import { useBrand } from "../appearance/brand";
import { Icon } from "../components/Icon";
import { LazyPiece, pieceSource } from "../components/LazyPiece";
import {
  Menu,
  MenuAccount,
  MenuGroup,
  MenuItem,
  MenuItemContent,
  MenuSeparator,
  menuItemClass,
} from "../components/Menu";
import { canOpenAdministration } from "../features/admin/visibility";
import { type MessageKey, useI18n } from "../i18n/i18n";
import { setTeamContext, teamContextQuery, useTeamContext } from "../org/teamContext";
import { currentOrgOf, switchOrg, useOrgPermissions } from "../org/useOrg";
import type { AllOrgsDialogProps } from "./AllOrgsDialog";
import { HOME_KEY } from "./homeApi";
import { useMenuButton } from "./useMenuButton";
import "./shellUx.css";

const BUILT_IN_ROLES = ["owner", "admin", "editor", "viewer"] as const;

interface OrgLink {
  to: NonNullable<LinkProps["to"]>;
  label: MessageKey;
}

/** The lists a team context scopes, read again after a switch. */
const SCOPED_KEYS = ["folders", "dashboards", HOME_KEY];

// "All organizations…" loads on first use, with the administration's calls it needs.
const ALL_ORGS = pieceSource<AllOrgsDialogProps>(() =>
  import("./AllOrgsDialog").then((module) => ({ default: module.AllOrgsDialog })),
);

/** A day as the user reads it, in their time zone. */
function formatDay(ms: number, language: string, zone: string | null): string {
  return new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    ...(zone === null ? {} : { timeZone: zone }),
  }).format(new Date(ms));
}

/**
 * The workspace card on top of the sidebar: the organization's mark, its name, the active team
 * below it (the role when the member has no team) and a chevron. It opens the organization menu:
 * who you are in it, the team to work in (with more than one to pick), and where its settings,
 * members and (for a server admin) the other organizations are. Without anything to open, it is a
 * plain card.
 */
export function OrgSwitcher({ me, rail }: { me: Me; rail: boolean }) {
  const { t, language, timeZone } = useI18n();
  const org = currentOrgOf(me);
  const permissions = useOrgPermissions();
  const menu = useMenuButton();
  const brand = useBrand();
  const router = useRouter();
  // Leaves the page first, so a dashboard with unsaved changes asks (its own dialog); only when
  // the start page was reached does the app switch and start over in the other organization.
  // `name`: an organization a server admin opens without a membership.
  async function switchTo(orgId: string, name?: string) {
    await router.navigate({ to: "/" });
    if (router.state.location.pathname === "/") {
      switchOrg(me, orgId, me.orgs.some((option) => option.id === orgId) ? undefined : name);
    }
  }
  const name = org?.name ?? brand.productName;
  const { context, team } = useTeamContext();
  const queryClient = useQueryClient();
  const chooseTeam = useMutation({
    mutationFn: (teamId: string | null) => setTeamContext(org?.id ?? "", teamId),
    onSuccess: async (stored) => {
      queryClient.setQueryData(teamContextQuery(org?.id ?? "").queryKey, stored);
      await Promise.all(
        SCOPED_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
  // One team needs no switching; the card names it all the same.
  const switchesTeams = context.teams.length > 1;

  // Members and Teams lead into the administration for who manages them, else to the read-only
  // pages (board Access084, D6): nobody lands on "No access".
  const manages = canOpenAdministration(permissions);
  const links: OrgLink[] = [];
  if (org !== undefined && permissions.has("settings:read")) {
    links.push({ to: "/admin/settings", label: "shell.org.settings" });
  }
  if (org !== undefined && permissions.has("users:read")) {
    links.push({ to: manages ? "/admin/members" : "/members", label: "shell.org.members" });
  }
  if (org !== undefined && permissions.has("teams:read")) {
    links.push({ to: manages ? "/admin/teams" : "/teams", label: "shell.org.teams" });
  }
  const [pickingOrg, setPickingOrg] = useState(false);
  const via = org?.viaServerAdmin === true;
  // Server admins: up to three organizations opened lately without a membership (a shortcut,
  // not an access), and "All organizations…" with a search.
  const recent = permissions.isServerAdmin
    ? (me.serverAdminOrgs ?? []).filter((option) => option.id !== org?.id).slice(0, 3)
    : [];

  const roleName =
    org === undefined
      ? null
      : via
        ? t("shell.org.serverAdminAccess")
        : BUILT_IN_ROLES.some((role) => role === org.role)
          ? t(`admin.role.${org.role as (typeof BUILT_IN_ROLES)[number]}`)
          : t("shell.org.customRole", { name: org.roleName ?? org.role });

  // Below the name: the team worked in, or the role for members without a team.
  const detail =
    context.teams.length === 0 ? roleName : (team?.name ?? t("shell.org.team.allAreas"));

  const content = (
    <>
      <span className="org-switcher__mark brand-tile" aria-hidden="true">
        <BrandMark />
      </span>
      <span className="org-switcher__text">
        <span className="org-switcher__name truncate" title={name}>
          {name}
        </span>
        {/* A space between the parts, so the accessible name reads as words. */}
        {detail === null ? null : (
          <>
            {" "}
            <span className="org-switcher__role truncate" title={detail}>
              {detail}
            </span>
          </>
        )}
      </span>
    </>
  );

  const others = me.orgs.length > 1 || (via && me.orgs.length > 0);
  if (links.length === 0 && !others && !switchesTeams && !permissions.isServerAdmin) {
    return (
      <div className="org-switcher org-switcher--static" title={rail ? name : undefined}>
        <span className="visually-hidden">{t("shell.org.label")}</span> {content}
      </div>
    );
  }

  return (
    <div className="menu-anchor org-switcher__anchor" ref={menu.anchorRef}>
      <button
        ref={menu.buttonRef}
        type="button"
        className="org-switcher"
        title={rail ? name : undefined}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        aria-controls={menu.open ? menu.menuId : undefined}
        onClick={menu.toggle}
        onKeyDown={menu.onButtonKeyDown}
      >
        <span className="visually-hidden">{t("shell.org.label")}</span> {content}
        <Icon name="chevronUpDown" className="org-switcher__chevron" />
      </button>
      {menu.open ? (
        <Menu
          ref={menu.menuRef}
          id={menu.menuId}
          label={t("shell.org.menu")}
          className="menu--down"
          onKeyDown={menu.onMenuKeyDown}
        >
          <MenuAccount
            name={name}
            detail={roleName === null ? null : t("shell.org.role", { role: roleName })}
          />
          <MenuSeparator />
          {via && org !== undefined ? (
            <MenuGroup labelId={`${menu.menuId}-via`} label={t("shell.org.openedVia")}>
              <MenuItem
                kind="radio"
                checked
                label={org.name}
                description={t("shell.org.notMember")}
                truncate
                onSelect={() => menu.closeMenu(true)}
              />
            </MenuGroup>
          ) : null}
          {others ? (
            <MenuGroup
              labelId={`${menu.menuId}-orgs`}
              label={t(permissions.isServerAdmin ? "shell.org.yours" : "shell.org.switch")}
            >
              {me.orgs.map((option) => (
                <MenuItem
                  key={option.id}
                  kind="radio"
                  checked={option.id === org?.id}
                  label={option.name}
                  truncate
                  onSelect={() => {
                    menu.closeMenu(true);
                    if (option.id !== org?.id) void switchTo(option.id);
                  }}
                />
              ))}
            </MenuGroup>
          ) : null}
          {recent.length > 0 ? (
            <MenuGroup labelId={`${menu.menuId}-recent`} label={t("shell.org.recent")}>
              {recent.map((option) => (
                <MenuItem
                  key={option.id}
                  label={option.name}
                  description={t("shell.org.openedAt", {
                    date: formatDay(option.openedAt, language, timeZone),
                  })}
                  truncate
                  onSelect={() => {
                    menu.closeMenu(true);
                    void switchTo(option.id, option.name);
                  }}
                />
              ))}
            </MenuGroup>
          ) : null}
          {permissions.isServerAdmin ? (
            <MenuItem
              label={t("shell.org.allSearch")}
              onSelect={() => {
                menu.closeMenu(true);
                setPickingOrg(true);
              }}
            />
          ) : null}
          {switchesTeams ? (
            <>
              {others || permissions.isServerAdmin ? <MenuSeparator /> : null}
              <MenuGroup labelId={`${menu.menuId}-teams`} label={t("shell.org.team.label")}>
                {[
                  ...context.teams.map((option) => ({ id: option.id, name: option.name })),
                  null,
                ].map((option) => (
                  <MenuItem
                    key={option?.id ?? "all"}
                    kind="radio"
                    checked={(option?.id ?? null) === context.teamId}
                    label={option?.name ?? t("shell.org.team.allAreas")}
                    truncate
                    onSelect={() => {
                      menu.closeMenu(true);
                      if ((option?.id ?? null) !== context.teamId) {
                        chooseTeam.mutate(option?.id ?? null);
                      }
                    }}
                  />
                ))}
              </MenuGroup>
            </>
          ) : null}
          {(others || switchesTeams || permissions.isServerAdmin) && links.length > 0 ? (
            <MenuSeparator />
          ) : null}
          {links.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              role="menuitem"
              tabIndex={-1}
              className={menuItemClass()}
              onClick={() => menu.closeMenu(true)}
            >
              <MenuItemContent label={t(link.label)} />
            </Link>
          ))}
        </Menu>
      ) : null}
      {pickingOrg ? (
        <LazyPiece
          source={ALL_ORGS}
          props={{
            currentId: org?.id,
            memberOf: me.orgs.map((option) => option.id),
            onClose: () => setPickingOrg(false),
            onOpen: (option) => {
              setPickingOrg(false);
              void switchTo(option.id, option.name);
            },
          }}
        />
      ) : null}
    </div>
  );
}
