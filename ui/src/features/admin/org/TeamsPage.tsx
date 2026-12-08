import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button } from "../../../components/Button";
import { ContextMenu, useRowContextMenu, withTrigger } from "../../../components/ContextMenu";
import { Hint } from "../../../components/Hint";
import { List, Row } from "../../../components/List";
import { Select } from "../../../components/Select";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../../components/ToolbarMenu";
import { useI18n } from "../../../i18n/i18n";
import { adminKeys, createTeam, deleteTeam, listTeams, type Team } from "../api";
import { ConfirmDialog } from "../components/Dialog";
import { usePagedList } from "../components/lists";
import { NameDialog } from "../components/NameDialog";
import { Notice, useNotice } from "../components/Notice";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { TEAM_ERRORS } from "../errorTexts";
import { allowedWhen, useAdminAccess, useAdminLinks } from "../sections";
import { holdsRole, useRoles } from "./shared";
import "../components/titleLink.css";

export function TeamsPage() {
  const { t } = useI18n();
  const access = useAdminAccess();
  const links = useAdminLinks();
  const orgId = access.orgId ?? "";
  const queryClient = useQueryClient();
  const canRead = access.has("teams:read");
  const canWrite = access.has("teams:write");
  const list = usePagedList(adminKeys.teams(orgId), (cursor) => listTeams(orgId, cursor), canRead);
  const roles = useRoles(access.orgId, access.has("roles:read"));
  const notice = useNotice();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Team | null>(null);
  // Who takes over the team's spaces, folders and dashboards: the organization or another team.
  // No default: who takes over is a decision, not something to confirm past.
  const [transferTo, setTransferTo] = useState("");
  const [choiceMissing, setChoiceMissing] = useState(false);
  const transferId = useId();
  const teams = list.items ?? [];
  const keys = useRowKeys(teams.length);

  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.org(orgId) });

  const remove = useMutation({
    mutationFn: (team: Team) => deleteTeam(orgId, team.id, transferTo),
    onSuccess: async (_, team) => {
      setDeleting(null);
      await refresh();
      notice.show({ message: t("admin.teams.deleted", { name: team.name }) });
    },
  });

  // Deleting takes the team's roles from its members; that needs holding them. The row's actions
  // sit in one menu, as on every other list (UIP-16).
  const entriesOf = (team: Team): ToolbarMenuEntry[] =>
    canWrite && team.roles.every((role) => holdsRole(access, role, roles.data))
      ? [
          {
            key: "delete",
            label: t("admin.common.deleteAsk"),
            danger: true,
            onSelect: () => {
              remove.reset();
              setTransferTo("");
              setChoiceMissing(false);
              setDeleting(team);
            },
          },
        ]
      : [];
  // A row's "…" on a right click, a long press or the menu key (board ContextMenus086, frame 6).
  const rowMenu = useRowContextMenu((id) => {
    const team = teams.find((each) => each.id === id);
    return team === undefined ? null : { title: team.name, entries: entriesOf(team) };
  });

  return (
    <Section
      title="admin.teams.title"
      lead="admin.teams.lead"
      allowed={allowedWhen(access, canRead)}
      actions={
        canWrite ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t("admin.teams.create")}
          </Button>
        ) : undefined
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <ContextMenu {...rowMenu.props} />
      {list.items === undefined ? (
        <LoadState error={list.query.error} onRetry={() => void list.query.refetch()} />
      ) : teams.length === 0 ? (
        <p className="admin-empty">{t("admin.teams.empty")}</p>
      ) : (
        <List label={t("admin.teams.title")} {...withTrigger(keys.listProps, rowMenu.trigger)}>
          {teams.map((team, index) => (
            <Row
              key={team.id}
              {...keys.rowProps(index)}
              {...rowMenu.row(team.id)}
              title={
                <Link className="admin-title-link" to={links.team(team.id)}>
                  {team.name}
                </Link>
              }
              meta={t(team.memberCount === 1 ? "admin.teams.memberOne" : "admin.teams.memberMany", {
                count: team.memberCount,
              })}
              actions={
                entriesOf(team).length > 0 ? (
                  <ToolbarMenu
                    label={t("admin.teams.moreFor", { name: team.name })}
                    icon="more"
                    entries={entriesOf(team)}
                  />
                ) : null
              }
            />
          ))}
        </List>
      )}
      {list.hasMore ? <Button onClick={list.loadMore}>{t("admin.common.showMore")}</Button> : null}
      {creating ? (
        <NameDialog
          open
          title={t("admin.teams.createTitle")}
          label={t("admin.teams.name")}
          submitLabel={t("admin.teams.createSubmit")}
          errors={TEAM_ERRORS}
          onClose={() => setCreating(false)}
          onSubmit={async (name) => {
            await createTeam(orgId, name);
            await refresh();
            notice.show({ message: t("admin.teams.created", { name }) });
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title={t("admin.teams.deleteTitle")}
        confirmLabel={t("admin.common.delete")}
        busy={remove.isPending}
        error={
          choiceMissing
            ? t("admin.teams.transferRequired")
            : remove.error === null
              ? null
              : errorText(t, remove.error, TEAM_ERRORS)
        }
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (transferTo === "") {
            setChoiceMissing(true);
          } else if (deleting !== null) {
            remove.mutate(deleting);
          }
        }}
      >
        <p>{t("admin.teams.deleteText", { name: deleting?.name ?? "" })}</p>
        <div className="field">
          <label className="field__label" htmlFor={transferId}>
            {t("admin.teams.transferTo")}
          </label>
          <Select
            id={transferId}
            value={transferTo}
            onChange={(next) => {
              setTransferTo(next);
              setChoiceMissing(false);
            }}
            aria-invalid={choiceMissing}
          >
            <option value="">{t("admin.teams.transferChoose")}</option>
            <option value="org">{t("admin.teams.transferToOrg")}</option>
            {teams
              .filter((team) => team.id !== deleting?.id)
              .map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
          </Select>
          <Hint>{t("admin.teams.transferHint")}</Hint>
        </div>
      </ConfirmDialog>
    </Section>
  );
}
