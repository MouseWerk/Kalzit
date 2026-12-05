import { getRouteApi, Link, Navigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Breadcrumbs } from "../../../components/Breadcrumbs";
import { Button } from "../../../components/Button";
import { Field, Input } from "../../../components/Field";
import { List, Row } from "../../../components/List";
import { type MessageKey, useI18n } from "../../../i18n/i18n";
import { useOrgPermissions } from "../../../org/useOrg";
import { useCrumbTitle } from "../../../shell/crumbTitle";
import { adminKeys, listMembers, listTeams, MAX_PAGE_SIZE, type Member } from "../api";
import { roleLabel } from "../catalog";
import { usePagedList } from "../components/lists";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { allowedWhen, useAdminAccess } from "../sections";
import { canOpenAdministration } from "../visibility";
import { useRoles } from "./shared";
import { TeamPage } from "./TeamPage";

/**
 * Members and Teams to read, outside the administration (board Access084, frame 10, D6): for
 * editors and viewers, reached through the organization menu. Who may manage them is led from
 * the same address into the administration. Values stand as text: no greyed-out controls.
 */

const teamRoute = getRouteApi("/_app/teams/$teamId");

/** How many names a lead line lists before "and n more". */
const NAMES_SHOWN = 3;

/** "Lea, Mira, Tarek" or "Lea, Mira, Tarek and 2 more". */
function nameList(t: ReturnType<typeof useI18n>["t"], names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).join(", ");
  return names.length > NAMES_SHOWN
    ? t("admin.read.more", { names: shown, count: names.length - NAMES_SHOWN })
    : shown;
}

/** The page's place in the breadcrumbs: the organization, then Members or Teams. */
function ReadCrumbs({ section, to }: { section: MessageKey; to: "/members" | "/teams" }) {
  const { t } = useI18n();
  const access = useAdminAccess();
  const page = useCrumbTitle();
  const org = { label: access.orgName ?? "" };
  return (
    <Breadcrumbs
      crumbs={
        page === undefined
          ? [org, { label: t(section) }]
          : [org, { label: t(section), link: { to } }, { label: page }]
      }
    />
  );
}

/** Members and Teams as two tabs, for whoever may read both. */
function ReadTabs() {
  const { t } = useI18n();
  const access = useAdminAccess();
  if (!access.has("users:read") || !access.has("teams:read")) {
    return null;
  }
  return (
    <nav className="tabs admin-read__tabs" aria-label={t("admin.read.tabs")}>
      <Link to="/members" className="tabs__tab" activeOptions={{ exact: true }}>
        {t("admin.members.title")}
      </Link>
      <Link to="/teams" className="tabs__tab" activeOptions={{ exact: true }}>
        {t("admin.teams.title")}
      </Link>
    </nav>
  );
}

/** The frame of a read page: who manages is sent to the administration's own page. */
function ReadFrame({ manage, children }: { manage: ReactNode; children: ReactNode }) {
  const permissions = useOrgPermissions();
  if (permissions.loaded && canOpenAdministration(permissions)) {
    return manage;
  }
  return <div className="page">{children}</div>;
}

export function MembersReadPage() {
  return (
    <ReadFrame manage={<Navigate to="/admin/members" replace />}>
      <ReadCrumbs section="admin.members.title" to="/members" />
      <MembersRead />
    </ReadFrame>
  );
}

function MembersRead() {
  const { t } = useI18n();
  const access = useAdminAccess();
  const orgId = access.orgId ?? "";
  const canRead = access.has("users:read");
  const list = usePagedList(
    [...adminKeys.members(orgId), "read"],
    (cursor) => listMembers(orgId, cursor, MAX_PAGE_SIZE),
    canRead && orgId !== "",
  );
  const [search, setSearch] = useState("");
  const members = list.items ?? [];
  const needle = search.trim().toLocaleLowerCase();
  const shown = members.filter(
    (member) =>
      needle === "" ||
      member.name.toLocaleLowerCase().includes(needle) ||
      member.email.toLocaleLowerCase().includes(needle),
  );
  const keys = useRowKeys(shown.length);
  // Who manages: the owners and admins among the loaded members.
  const managers = members
    .filter((member) => member.role === "owner" || member.role === "admin")
    .map((member) => member.name);
  const org = access.orgName ?? "";
  const lead =
    managers.length === 0
      ? t("admin.read.membersLeadPlain", { org })
      : t("admin.read.membersLead", { org, names: nameList(t, managers) });
  return (
    <Section
      title="admin.members.title"
      leadText={lead}
      tabs={<ReadTabs />}
      allowed={allowedWhen(access, canRead)}
    >
      <Field label={t("admin.read.search")} className="admin-read__search">
        <Input
          type="search"
          value={search}
          autoComplete="off"
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      {list.items === undefined ? (
        <LoadState error={list.query.error} onRetry={() => void list.query.refetch()} />
      ) : shown.length === 0 ? (
        <p className="admin-empty">{t("admin.read.noMatch")}</p>
      ) : (
        <List label={t("admin.members.title")} {...keys.listProps}>
          {shown.map((member, index) => (
            <Row
              key={member.userId}
              {...keys.rowProps(index)}
              title={member.name}
              meta={member.email}
              detail={<MemberFacts member={member} />}
            />
          ))}
        </List>
      )}
      <p className="admin-read__count" role="status">
        {t(members.length === 1 ? "admin.teams.memberOne" : "admin.teams.memberMany", {
          count: members.length,
        })}
      </p>
      {list.hasMore ? <Button onClick={list.loadMore}>{t("admin.common.showMore")}</Button> : null}
    </Section>
  );
}

/** A member's role and teams as text. */
function MemberFacts({ member }: { member: Member }) {
  const { t } = useI18n();
  const builtIn = ["owner", "admin", "editor", "viewer"].includes(member.role);
  const role = builtIn
    ? roleLabel(t, member.role, undefined)
    : t("admin.read.customRole", { name: member.roleName ?? member.role });
  const teams = member.teams ?? [];
  return (
    <>
      {role} · {teams.length === 0 ? t("admin.read.noTeam") : teams.join(", ")}
    </>
  );
}

export function TeamsReadPage() {
  return (
    <ReadFrame manage={<Navigate to="/admin/teams" replace />}>
      <ReadCrumbs section="admin.teams.title" to="/teams" />
      <TeamsRead />
    </ReadFrame>
  );
}

function TeamsRead() {
  const { t } = useI18n();
  const access = useAdminAccess();
  const orgId = access.orgId ?? "";
  const canRead = access.has("teams:read");
  const list = usePagedList(
    [...adminKeys.teams(orgId), "read"],
    (cursor) => listTeams(orgId, cursor, MAX_PAGE_SIZE),
    canRead && orgId !== "",
  );
  const roles = useRoles(access.orgId, access.has("roles:read"));
  const teams = list.items ?? [];
  const keys = useRowKeys(teams.length);
  return (
    <Section
      title="admin.teams.title"
      leadText={t("admin.read.teamsLead", { org: access.orgName ?? "" })}
      tabs={<ReadTabs />}
      allowed={allowedWhen(access, canRead)}
    >
      {list.items === undefined ? (
        <LoadState error={list.query.error} onRetry={() => void list.query.refetch()} />
      ) : teams.length === 0 ? (
        <p className="admin-empty">{t("admin.teams.empty")}</p>
      ) : (
        <List label={t("admin.teams.title")} {...keys.listProps}>
          {teams.map((team, index) => {
            const admins = (team.admins ?? []).map((admin) => admin.name);
            const facts = [
              t(team.memberCount === 1 ? "admin.teams.memberOne" : "admin.teams.memberMany", {
                count: team.memberCount,
              }),
              team.roles.length === 0
                ? t("admin.read.noTeamRoles")
                : t("admin.read.teamRoles", {
                    roles: team.roles.map((role) => roleLabel(t, role, roles.data)).join(", "),
                  }),
              admins.length === 0
                ? t("admin.read.noTeamAdmin")
                : t("admin.read.teamAdmins", { names: nameList(t, admins) }),
            ];
            return (
              <Row
                key={team.id}
                {...keys.rowProps(index)}
                title={
                  <Link to="/teams/$teamId" params={{ teamId: team.id }}>
                    {team.name}
                  </Link>
                }
                meta={
                  team.callerRole == null
                    ? facts.join(" · ")
                    : `${t(
                        team.callerRole === "maintainer"
                          ? "admin.read.yourTeamAdmin"
                          : "admin.read.yourTeam",
                      )} · ${facts.join(" · ")}`
                }
              />
            );
          })}
        </List>
      )}
      {list.hasMore ? <Button onClick={list.loadMore}>{t("admin.common.showMore")}</Button> : null}
      {access.has("users:read") ? null : <p className="admin-empty">{t("admin.read.namesHint")}</p>}
    </Section>
  );
}

/** One team to read; its Team-Admins manage it here (board Access084, D6 and D9). */
export function TeamReadRoutePage() {
  const { teamId } = teamRoute.useParams();
  return (
    <ReadFrame manage={<Navigate to="/admin/teams/$teamId" params={{ teamId }} replace />}>
      <ReadCrumbs section="admin.teams.title" to="/teams" />
      <TeamPage key={teamId} teamId={teamId} listPath="/teams" />
    </ReadFrame>
  );
}
