import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { type FormEvent, useDeferredValue, useId, useState } from "react";
import { Badge } from "../../../components/Badge";
import { Button, buttonClass } from "../../../components/Button";
import { Card } from "../../../components/Card";
import { Field, Input } from "../../../components/Field";
import { Icon } from "../../../components/Icon";
import { List, Row } from "../../../components/List";
import { Notice as KitNotice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { ToolbarMenu } from "../../../components/ToolbarMenu";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { errorReason, reasonText } from "../../datasources/reasons";
import {
  adminKeys,
  fetchTeam,
  listMembers,
  listTeamCandidates,
  listTeamMembers,
  MAX_PAGE_SIZE,
  MAX_TEAM_ROLES,
  putTeamMember,
  removeTeamMember,
  renameTeam,
  setTeamRoles,
  TEAM_ROLES,
  type TeamMember,
  type TeamRole,
} from "../api";
import { isBuiltInRole, roleLabel } from "../catalog";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import { usePagedList } from "../components/lists";
import { NameDialog } from "../components/NameDialog";
import { Notice, useNotice } from "../components/Notice";
import { PagedSelect } from "../components/PagedSelect";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { errorText, TEAM_ERRORS } from "../errors";
import { allowedWhen, useAdminAccess } from "../sections";
import { groupsText, holdsRole, useRoles } from "./shared";
import { TeamGroupsCard } from "./TeamGroups";

const TEAM_ROLE_TEXT = {
  member: "admin.teams.teamRole.member",
  maintainer: "admin.teams.teamRole.maintainer",
} as const;

const teamRoute = getRouteApi("/_app/admin/teams/$teamId");

/** The team page as a route; keyed, so moving between teams starts with fresh state. */
export function TeamRoutePage() {
  const { teamId } = teamRoute.useParams();
  return <TeamPage key={teamId} teamId={teamId} listPath="/admin/teams" />;
}

function sameRoles(a: readonly string[], b: readonly string[]): boolean {
  return [...a].sort().join("\n") === [...b].sort().join("\n");
}

/**
 * One team: its members with their team role, and the roles the team gives its members. In the
 * administration and, for everyone else, as a read page (`listPath` "/teams"), where the team's
 * Team-Admins manage it: rename, roles they hold, members (board Access084, D9).
 */
export function TeamPage({
  teamId,
  listPath,
}: {
  teamId: string;
  listPath: "/admin/teams" | "/teams";
}) {
  const { t, language, timeZone } = useI18n();
  const when = (ms: number) => formatDateTime(ms, language, timeZone);
  const access = useAdminAccess();
  const orgId = access.orgId ?? "";
  const queryClient = useQueryClient();
  const canRead = access.has("teams:read");
  const canWrite = access.has("teams:write");
  const team = useQuery({
    queryKey: adminKeys.team(orgId, teamId),
    queryFn: () => fetchTeam(orgId, teamId),
    enabled: canRead && orgId !== "",
  });
  // The member list needs users:read or a place in the team (docs/api/access.md, Teams).
  const callerRole = team.data?.callerRole ?? null;
  const seesMembers = access.has("users:read") || callerRole !== null;
  const members = usePagedList(
    [...adminKeys.team(orgId, teamId), "members"],
    (cursor) => listTeamMembers(orgId, teamId, cursor),
    canRead && orgId !== "" && team.data !== undefined && seesMembers,
  );
  const roles = useRoles(access.orgId, access.has("roles:read"));
  const notice = useNotice();
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [changingRoles, setChangingRoles] = useState(false);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  // "Mitglied suchen": a filter over the loaded members, by name or address (board frame 11).
  const [search, setSearch] = useState("");
  const loaded = members.items ?? [];
  const needle = search.trim().toLowerCase();
  const rows =
    needle === ""
      ? loaded
      : loaded.filter(
          (member) =>
            member.name.toLowerCase().includes(needle) ||
            member.email.toLowerCase().includes(needle),
        );
  const keys = useRowKeys(rows.length);
  const assigned = team.data?.roles ?? [];

  // Who joins or leaves the team gains or loses its roles, so changing members needs holding
  // them, plus teams:members or being a maintainer of this team (docs/api/access.md, Teams).
  // The server says the caller's own role, also before (or without) the member list (RG-25).
  const isMaintainer = callerRole === "maintainer";
  // Team-Admins rename their team and set the roles they hold themselves (RG-24, D9).
  const canRename = canWrite || isMaintainer;
  const canSetRoles = canWrite || isMaintainer;
  const holdsTeamRoles = assigned.every((role) => holdsRole(access, role, roles.data));
  const canManageMembers =
    (access.has("teams:members") || isMaintainer) && holdsTeamRoles && team.data !== undefined;

  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.teams(orgId) });

  // Team memberships carry no version: undo puts back the team role as it was when changed here.
  const changeTeamRole = useMutation({
    mutationFn: (input: { member: TeamMember; role: TeamRole; undo: boolean }) =>
      putTeamMember(orgId, teamId, input.member.userId, input.role),
    onSuccess: async (changed, { member, undo }) => {
      await refresh();
      const message = t("admin.teams.teamRoleChanged", {
        name: member.name,
        role: t(TEAM_ROLE_TEXT[changed.role]),
      });
      notice.show(
        undo
          ? { message }
          : {
              message,
              undo: () => changeTeamRole.mutate({ member: changed, role: member.role, undo: true }),
            },
      );
    },
    onError: (error) => notice.showError(errorText(t, error, TEAM_ERRORS)),
  });

  const remove = useMutation({
    mutationFn: (member: TeamMember) => removeTeamMember(orgId, teamId, member.userId),
    onSuccess: async (_, member) => {
      setRemoving(null);
      await refresh();
      notice.show({ message: t("admin.teams.memberRemoved", { name: member.name }) });
    },
  });

  const changeRoles = useMutation({
    mutationFn: async (input: { next: string[]; previous: string[]; undo: boolean }) => {
      if (input.undo) {
        // Roles carry no version: undo first checks that nobody changed them since.
        const current = await fetchTeam(orgId, teamId);
        if (!sameRoles(current.roles, input.previous)) {
          throw new ChangedMeanwhile();
        }
      }
      return setTeamRoles(orgId, teamId, input.next);
    },
    onSuccess: async (changed, { previous, undo }) => {
      await refresh();
      const message = t(undo ? "admin.teams.rolesRestored" : "admin.teams.rolesChanged");
      notice.show(
        undo
          ? { message }
          : {
              message,
              undo: () =>
                changeRoles.mutate({ next: previous, previous: changed.roles, undo: true }),
            },
      );
    },
    onError: async (error) => {
      if (error instanceof ChangedMeanwhile) {
        await refresh();
        notice.showError(t("admin.common.changedMeanwhile"));
        return;
      }
      notice.showError(errorText(t, error, TEAM_ERRORS));
    },
  });

  const back = (
    <Link to={listPath} className="back-link">
      <Icon name="back" />
      {t("admin.teams.back")}
    </Link>
  );

  const offeredRoles = (roles.data ?? []).filter((role) => role.id !== "owner");
  const full = assigned.length >= MAX_TEAM_ROLES;

  // The header's line (board frame 11): members, Team-Admins, and the space when it is offered.
  const meta =
    team.data === undefined
      ? undefined
      : [
          t(
            team.data.memberCount === 1
              ? "admin.teams.meta.membersOne"
              : "admin.teams.meta.members",
            {
              count: team.data.memberCount,
            },
          ),
          t(
            (team.data.admins ?? []).length === 1
              ? "admin.teams.meta.adminsOne"
              : "admin.teams.meta.admins",
            { count: (team.data.admins ?? []).length },
          ),
          ...(team.data.spaceFolderId == null
            ? []
            : [
                t(
                  team.data.spaceDashboards === 1
                    ? "admin.teams.meta.spaceOne"
                    : "admin.teams.meta.space",
                  { count: team.data.spaceDashboards ?? 0 },
                ),
              ]),
        ].join(" · ");
  const offersSpace = team.data?.spaceFolderId != null;
  // A Team-Admin without teams:write gives and takes only roles they hold (board frame 11).
  const heldRoles = offeredRoles.filter((role) => holdsRole(access, role.id, roles.data));
  const givenByAdmin = assigned.filter((role) => !holdsRole(access, role, roles.data));

  return (
    <Section
      title="admin.teams.title"
      heading={team.data?.name}
      back={back}
      leadText={meta}
      allowed={allowedWhen(access, canRead)}
      actions={
        team.data === undefined || (!offersSpace && !canRename) ? undefined : (
          <>
            {/* Board Access084, frame 11: the team's space, when the server says it may be opened. */}
            {team.data.spaceFolderId == null ? null : (
              <Link
                to="/dashboards"
                search={{ folder: team.data.spaceFolderId }}
                className={buttonClass()}
              >
                {t("admin.teams.openSpace")}
              </Link>
            )}
            {canRename ? (
              <ToolbarMenu
                label={t("admin.teams.moreActions")}
                icon="more"
                entries={[
                  {
                    key: "rename",
                    label: t("admin.teams.rename"),
                    onSelect: () => setRenaming(true),
                  },
                ]}
              />
            ) : null}
          </>
        )
      }
    >
      {changingRoles ? null : <Notice notice={notice.notice} onDismiss={notice.clear} />}
      {team.data === undefined ? (
        <LoadState error={team.error} onRetry={() => void team.refetch()} />
      ) : (
        <>
          <Card
            title={t("admin.teams.members")}
            // One header row (board frame 11): the title, a compact search, then "Hinzufügen…".
            headerSearch={
              seesMembers && loaded.length > 0 ? (
                <Input
                  type="search"
                  aria-label={t("admin.teams.searchMember")}
                  placeholder={t("admin.teams.searchMember")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              ) : null
            }
            headerEnd={
              canManageMembers ? (
                <Button
                  size="small"
                  aria-label={t("admin.teams.addMemberNamed")}
                  onClick={() => setAdding(true)}
                >
                  {t("admin.teams.addMember")}
                </Button>
              ) : null
            }
          >
            {!holdsTeamRoles && (access.has("teams:members") || isMaintainer) ? (
              <div className="admin-card__body">
                <p className="admin-section__lead">{t("admin.teams.rolesAboveYou")}</p>
              </div>
            ) : null}
            {!seesMembers ? (
              <div className="admin-card__body">
                <p className="admin-empty">{t("admin.read.namesHint")}</p>
              </div>
            ) : members.items === undefined ? (
              <div className="admin-card__body">
                <LoadState
                  error={members.query.error}
                  onRetry={() => void members.query.refetch()}
                />
              </div>
            ) : loaded.length === 0 ? (
              <div className="admin-card__body">
                <p className="admin-empty">{t("admin.teams.noMembers")}</p>
              </div>
            ) : rows.length === 0 ? (
              <div className="admin-card__body">
                <p className="admin-empty">{t("admin.teams.noMatch")}</p>
              </div>
            ) : (
              <List label={t("admin.teams.members")} flush {...keys.listProps}>
                {rows.map((member, index) => (
                  <Row
                    key={member.userId}
                    {...keys.rowProps(index)}
                    title={member.name}
                    // Without users:read the server sends names only (board Access084, frame 10).
                    meta={
                      access.has("users:read") && member.email !== "" ? member.email : undefined
                    }
                    // "Herkunft" (frame 11): by hand with who and when, through a group, or both.
                    detail={originText(t, member, when)}
                    actions={
                      canManageMembers ? (
                        <>
                          <Select
                            aria-label={t("admin.teams.teamRoleOf", { name: member.name })}
                            value={member.role}
                            aria-disabled={changeTeamRole.isPending}
                            onChange={(next) => {
                              const role = TEAM_ROLES.find((candidate) => candidate === next);
                              if (role !== undefined && !changeTeamRole.isPending) {
                                changeTeamRole.mutate({ member, role, undo: false });
                              }
                            }}
                          >
                            {TEAM_ROLES.map((role) => (
                              <option key={role} value={role}>
                                {t(TEAM_ROLE_TEXT[role])}
                              </option>
                            ))}
                          </Select>
                          <Button
                            aria-label={t("admin.teams.removeMemberNamed", { name: member.name })}
                            onClick={() => {
                              remove.reset();
                              setRemoving(member);
                            }}
                          >
                            {t("admin.common.removeAsk")}
                          </Button>
                        </>
                      ) : (
                        <Badge>{t(TEAM_ROLE_TEXT[member.role])}</Badge>
                      )
                    }
                  />
                ))}
              </List>
            )}
            {seesMembers && members.items !== undefined && loaded.length > 0 ? (
              <div className="admin-card__body">
                <p className="admin-table__muted">
                  {t(team.data.memberCount === 1 ? "admin.teams.shownOne" : "admin.teams.shown", {
                    count: team.data.memberCount,
                    shown: rows.length,
                  })}
                  {team.data.groupMembers === undefined
                    ? null
                    : ` · ${t("admin.teams.origins", {
                        group: team.data.groupMembers,
                        hand: team.data.memberCount - team.data.groupMembers,
                      })}`}
                </p>
              </div>
            ) : null}
            {members.hasMore ? (
              <div className="admin-card__body">
                <Button onClick={members.loadMore}>{t("admin.common.showMore")}</Button>
              </div>
            ) : null}
          </Card>

          <div className="admin-card-pair">
            <Card
              title={t("admin.teams.roles")}
              headerEnd={
                canSetRoles && roles.data !== undefined ? (
                  <Button
                    size="small"
                    aria-label={t("admin.teams.changeRolesNamed")}
                    onClick={() => setChangingRoles(true)}
                  >
                    {t("admin.teams.changeRoles")}
                  </Button>
                ) : null
              }
            >
              <div className="admin-card__body">
                {assigned.length === 0 ? (
                  <p className="admin-empty">{t("admin.teams.noRoles")}</p>
                ) : (
                  <ul className="admin-tags" aria-label={t("admin.teams.roles")}>
                    {assigned.map((role) => (
                      <li key={role} className="admin-badge">
                        {roleLabel(t, role, roles.data)}
                        {isBuiltInRole(role) ? null : t("admin.teams.customRoleSuffix")}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="admin-section__lead">
                  {t("admin.teams.rolesLead", { count: MAX_TEAM_ROLES })}
                </p>
                {isMaintainer && !canWrite ? (
                  <p className="admin-section__lead">
                    {t("admin.teams.rolesYouHold", {
                      roles:
                        heldRoles.length === 0
                          ? t("admin.teams.rolesYouHoldNone")
                          : heldRoles.map((role) => roleLabel(t, role.id, roles.data)).join(", "),
                    })}
                    {givenByAdmin.length === 0
                      ? null
                      : ` ${t(
                          givenByAdmin.length === 1
                            ? "admin.teams.rolesGivenByAdminOne"
                            : "admin.teams.rolesGivenByAdmin",
                          {
                            roles: givenByAdmin
                              .map((role) =>
                                t("admin.teams.quotedRole", {
                                  role: roleLabel(t, role, roles.data),
                                }),
                              )
                              .join(", "),
                          },
                        )}`}
                  </p>
                ) : null}
              </div>
            </Card>
            <TeamGroupsCard
              orgId={orgId}
              teamId={teamId}
              teamName={team.data.name}
              canWrite={canWrite}
              notice={notice}
            />
          </div>
        </>
      )}
      {changingRoles && roles.data !== undefined ? (
        <Dialog
          open
          title={t("admin.teams.changeRolesTitle", { name: team.data?.name ?? "" })}
          onClose={() => setChangingRoles(false)}
        >
          <Notice notice={notice.notice} onDismiss={notice.clear} />
          <fieldset className="admin-fieldset">
            <legend>{t("admin.teams.roles")}</legend>
            <div className="admin-checks">
              {offeredRoles.map((role) => {
                const checked = assigned.includes(role.id);
                // Giving and taking a team role both need holding its permissions. A role
                // that stays changes nothing, so a stronger role an admin gave does not block
                // the others (docs/api/access.md, Teams; board Access084, D13).
                const held = holdsRole(access, role.id, roles.data);
                const blocked = !held || (!checked && full);
                return (
                  <label key={role.id} className="admin-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={blocked}
                      aria-disabled={changeRoles.isPending}
                      onChange={() => {
                        if (changeRoles.isPending) {
                          return;
                        }
                        changeRoles.mutate({
                          next: checked
                            ? assigned.filter((id) => id !== role.id)
                            : [...assigned, role.id],
                          previous: assigned,
                          undo: false,
                        });
                      }}
                    />
                    <span>{roleLabel(t, role.id, roles.data)}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </Dialog>
      ) : null}
      {renaming && team.data !== undefined ? (
        <NameDialog
          open
          title={t("admin.teams.renameTitle")}
          label={t("admin.teams.name")}
          initial={team.data.name}
          submitLabel={t("admin.common.save")}
          errors={TEAM_ERRORS}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            await renameTeam(orgId, teamId, name);
            await refresh();
            notice.show({ message: t("admin.teams.renamed", { name }) });
          }}
        />
      ) : null}
      {adding ? (
        <AddTeamMemberDialog
          orgId={orgId}
          teamId={teamId}
          present={loaded.map((member) => member.userId)}
          pickByName={!access.has("users:read")}
          onClose={() => setAdding(false)}
          onAdded={async (name) => {
            setAdding(false);
            await refresh();
            notice.show({ message: t("admin.teams.memberAdded", { name }) });
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t("admin.teams.removeMemberTitle")}
        confirmLabel={t("admin.common.remove")}
        busy={remove.isPending}
        error={remove.error === null ? null : removeErrorText(t, remove.error)}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing !== null) {
            remove.mutate(removing);
          }
        }}
      >
        {t("admin.teams.removeMemberText", {
          name: removing?.name ?? "",
          team: team.data?.name ?? "",
        })}
      </ConfirmDialog>
    </Section>
  );
}

/** Why a removal from the team failed: an "IdP entscheidet" group keeps the person in it. */
function removeErrorText(t: Translate, error: unknown): string {
  const reason = errorReason(error);
  const said = reason === undefined ? undefined : reasonText(t, reason);
  return said ?? errorText(t, error, TEAM_ERRORS);
}

/**
 * Where a member comes from ("Herkunft", board Access084, frame 11): by hand, with who added them
 * and when; through a group; or by hand with a group leading them in as well. Nothing for those
 * the server does not tell.
 */
function originText(
  t: Translate,
  member: TeamMember,
  when: (ms: number) => string,
): string | undefined {
  const groups = member.groups ?? [];
  if (member.byHand === undefined) {
    return groups.length === 0 ? undefined : groupsText(t, groups);
  }
  if (!member.byHand) {
    return groups.length === 0 ? t("admin.teams.origin.group") : groupsText(t, groups);
  }
  if (groups.length > 0) {
    return t("admin.teams.origin.handAndGroup", {
      groups: groups
        .map((origin) => t("admin.teams.origin.groupName", { group: origin.group }))
        .join(", "),
    });
  }
  const date = when(member.addedAt);
  return member.addedByName === undefined
    ? t("admin.teams.origin.hand", { date })
    : t("admin.teams.origin.handBy", { name: member.addedByName, date });
}

/** Undo found the value changed by someone else since the change it would revert. */
class ChangedMeanwhile extends Error {}

function AddTeamMemberDialog({
  orgId,
  teamId,
  present,
  pickByName,
  onClose,
  onAdded,
}: {
  orgId: string;
  teamId: string;
  present: readonly string[];
  /** Without users:read: a search by name over who may join (Team-Admins, RG-24). */
  pickByName: boolean;
  onClose: () => void;
  onAdded: (name: string) => void;
}) {
  const { t } = useI18n();
  const memberId = useId();
  const candidates = usePagedList(
    [...adminKeys.members(orgId), "picker"],
    (cursor) => listMembers(orgId, cursor, MAX_PAGE_SIZE),
    !pickByName,
  );
  const [search, setSearch] = useState("");
  const deferred = useDeferredValue(search.trim());
  const named = useQuery({
    queryKey: [...adminKeys.team(orgId, teamId), "candidates", deferred],
    queryFn: ({ signal }) => listTeamCandidates(orgId, teamId, deferred, signal),
    enabled: pickByName,
  });
  const options = pickByName
    ? named.data?.map((candidate) => ({ id: candidate.userId, label: candidate.name }))
    : candidates.items
        ?.filter((member) => !present.includes(member.userId))
        .map((member) => ({
          id: member.userId,
          label: t("admin.common.nameAndEmail", { name: member.name, email: member.email }),
        }));
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<TeamRole>("member");
  const chosen = options?.find((option) => option.id === userId) ?? options?.[0];
  const add = useMutation({
    mutationFn: (id: string) => putTeamMember(orgId, teamId, id, role),
    onSuccess: (added) => onAdded(added.name),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (chosen !== undefined && !add.isPending) {
      add.mutate(chosen.id);
    }
  }

  // Everyone is in the team already; with a search, only when nothing was typed.
  const empty =
    options !== undefined &&
    options.length === 0 &&
    (pickByName ? deferred === "" : !candidates.hasMore);
  return (
    <Dialog
      open
      title={t("admin.teams.addMemberTitle")}
      onClose={onClose}
      onSubmit={submit}
      footer={
        options === undefined || empty ? undefined : (
          <Button
            variant="primary"
            type="submit"
            aria-disabled={add.isPending || chosen === undefined}
          >
            {t("admin.teams.addMemberSubmit")}
          </Button>
        )
      }
    >
      {empty ? (
        <p>{t("admin.teams.everyoneIn")}</p>
      ) : (
        <>
          {pickByName ? (
            <>
              <Field label={t("admin.teams.searchCandidate")}>
                <Input
                  type="search"
                  value={search}
                  autoComplete="off"
                  data-autofocus
                  onChange={(event) => setSearch(event.target.value)}
                />
              </Field>
              <Field label={t("admin.teams.member")}>
                {options === undefined ? (
                  <LoadState error={named.error} onRetry={() => void named.refetch()} />
                ) : options.length === 0 ? (
                  <p className="admin-empty">{t("admin.teams.noCandidate")}</p>
                ) : (
                  <Select value={chosen?.id ?? ""} onChange={setUserId}>
                    {options.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </>
          ) : (
            <Field label={t("admin.teams.member")} id={memberId}>
              <PagedSelect
                id={memberId}
                value={chosen?.id ?? ""}
                onChange={setUserId}
                options={options}
                error={candidates.query.error}
                onRetry={() => void candidates.query.refetch()}
                hasMore={candidates.hasMore}
                onMore={candidates.loadMore}
                loadingMore={candidates.loadingMore}
              />
            </Field>
          )}
          <Field label={t("admin.teams.teamRole")} hint={t("admin.teams.teamRoleHint")}>
            <Select
              value={role}
              onChange={(choice) => {
                const next = TEAM_ROLES.find((candidate) => candidate === choice);
                if (next !== undefined) {
                  setRole(next);
                }
              }}
            >
              {TEAM_ROLES.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {t(TEAM_ROLE_TEXT[candidate])}
                </option>
              ))}
            </Select>
          </Field>
          {add.error === null ? null : (
            <KitNotice tone="danger" role="alert">
              {errorText(t, add.error, TEAM_ERRORS)}
            </KitNotice>
          )}
        </>
      )}
    </Dialog>
  );
}
