import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { isApiError } from "../../../api/client";
import { trimWhitespace } from "../../../auth/validation";
import { Button } from "../../../components/Button";
import { Card } from "../../../components/Card";
import { Field } from "../../../components/Field";
import { List, Row } from "../../../components/List";
import { Notice as KitNotice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { TextField } from "../../../components/TextField";
import { useI18n } from "../../../i18n/i18n";
import { errorReason } from "../../datasources/reasons";
import {
  adminKeys,
  fetchTeamGroups,
  linkTeamGroup,
  type TeamGroupLink,
  type TeamGroups,
  unlinkTeamGroup,
} from "../api";
import { Dialog } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import type { useNotice } from "../components/Notice";
import { LoadState } from "../components/Section";
import { errorText, TEAM_ERRORS } from "../errors";

/**
 * "Gruppen aus der Anmeldung" (board Access084, frame 11; D7): the groups of the providers a
 * server admin allowed for the organization that lead members into this team, and the server
 * admin's own mappings into it as text. Org admins with `teams:write` link and unlink.
 */
export function TeamGroupsCard({
  orgId,
  teamId,
  teamName,
  canWrite,
  notice,
}: {
  orgId: string;
  teamId: string;
  teamName: string;
  canWrite: boolean;
  notice: ReturnType<typeof useNotice>;
}) {
  const { t, language, timeZone } = useI18n();
  const queryClient = useQueryClient();
  const key = [...adminKeys.team(orgId, teamId), "groups"];
  const groups = useQuery({ queryKey: key, queryFn: () => fetchTeamGroups(orgId, teamId) });
  const [linking, setLinking] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  const unlink = useMutation({
    mutationFn: (link: TeamGroupLink) => unlinkTeamGroup(orgId, teamId, link.id),
    onSuccess: async (_, link) => {
      await refresh();
      notice.show({
        message: t("admin.teamGroups.unlinked", { group: link.group }),
        // Undo links the same group again; it is a new link with today's date.
        undo: () => {
          void linkTeamGroup(orgId, teamId, { providerId: link.providerId, group: link.group })
            .then(refresh)
            .catch((error: unknown) => notice.showError(errorText(t, error, TEAM_ERRORS)));
        },
      });
    },
    onError: (error) => notice.showError(errorText(t, error, TEAM_ERRORS)),
  });

  const data = groups.data;
  const canLink = canWrite && (data?.providers.length ?? 0) > 0;
  return (
    <Card
      title={t("admin.teamGroups.title")}
      headerEnd={
        canLink ? (
          <Button size="small" onClick={() => setLinking(true)}>
            {t("admin.teamGroups.link")}
          </Button>
        ) : null
      }
    >
      {data === undefined ? (
        <div className="admin-card__body">
          <LoadState error={groups.error} onRetry={() => void groups.refetch()} />
        </div>
      ) : data.links.length === 0 && data.serverMappings.length === 0 ? (
        <div className="admin-card__body">
          <p className="admin-empty">
            {t(
              canWrite && data.providers.length === 0
                ? "admin.teamGroups.noProvider"
                : "admin.teamGroups.none",
            )}
          </p>
        </div>
      ) : (
        <List label={t("admin.teamGroups.title")} flush>
          {data.links.map((link) => (
            <Row
              key={link.id}
              title={link.group}
              meta={t("admin.teamGroups.linkMeta", {
                provider: link.provider,
                count: link.people,
                by: link.createdByName ?? "–",
                date: formatDateTime(link.createdAt, language, timeZone),
              })}
              actions={
                canWrite ? (
                  <Button
                    aria-label={t("admin.teamGroups.unlinkNamed", { group: link.group })}
                    aria-disabled={unlink.isPending}
                    onClick={() => {
                      if (!unlink.isPending) {
                        unlink.mutate(link);
                      }
                    }}
                  >
                    {t("admin.teamGroups.unlink")}
                  </Button>
                ) : undefined
              }
            />
          ))}
          {data.serverMappings.map((mapping) => (
            <Row
              key={`server-${mapping.provider}-${mapping.group}`}
              title={mapping.group}
              meta={t("admin.teamGroups.serverMapping", { provider: mapping.provider })}
            />
          ))}
        </List>
      )}
      <div className="admin-card__body">
        <p className="admin-section__lead">{t("admin.teamGroups.lead")}</p>
      </div>
      {linking && data !== undefined ? (
        <LinkGroupDialog
          orgId={orgId}
          teamId={teamId}
          teamName={teamName}
          providers={data.providers}
          onClose={() => setLinking(false)}
          onLinked={async (group) => {
            setLinking(false);
            await refresh();
            notice.show({ message: t("admin.teamGroups.linked", { group }) });
          }}
        />
      ) : null}
    </Card>
  );
}

/** "Gruppe verknüpfen": a provider the server admin allowed, and the group's name or id. */
function LinkGroupDialog({
  orgId,
  teamId,
  teamName,
  providers,
  onClose,
  onLinked,
}: {
  orgId: string;
  teamId: string;
  teamName: string;
  providers: TeamGroups["providers"];
  onClose: () => void;
  onLinked: (group: string) => void;
}) {
  const { t } = useI18n();
  const [providerId, setProviderId] = useState(providers[0]?.id ?? "");
  const [group, setGroup] = useState("");
  const [groupError, setGroupError] = useState<string | undefined>(undefined);
  const groupRef = useRef<HTMLInputElement>(null);
  const link = useMutation({
    mutationFn: () => linkTeamGroup(orgId, teamId, { providerId, group: trimWhitespace(group) }),
    onSuccess: () => onLinked(trimWhitespace(group)),
    onError: (error) => {
      const reason = errorReason(error)?.reason;
      if (reason === "sso.team_group_linked") {
        setGroupError(t("admin.teamGroups.alreadyLinked"));
        groupRef.current?.focus();
      } else if (isApiError(error) && error.field === "group") {
        setGroupError(t("admin.teamGroups.groupInvalid"));
        groupRef.current?.focus();
      }
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (link.isPending) {
      return;
    }
    if (trimWhitespace(group) === "") {
      setGroupError(t("admin.teamGroups.groupRequired"));
      groupRef.current?.focus();
      return;
    }
    link.mutate();
  }

  const reason = link.error === null ? undefined : errorReason(link.error)?.reason;
  const formError =
    link.error === null ||
    reason === "sso.team_group_linked" ||
    (isApiError(link.error) && link.error.field === "group")
      ? null
      : reason === "sso.team_provider_not_allowed"
        ? t("admin.teamGroups.providerNotAllowed")
        : errorText(t, link.error, TEAM_ERRORS);

  return (
    <Dialog
      open
      title={t("admin.teamGroups.linkTitle", { team: teamName })}
      onClose={onClose}
      initialFocus={groupRef}
      onSubmit={submit}
      footer={
        <Button variant="primary" type="submit" aria-disabled={link.isPending}>
          {t("admin.teamGroups.linkSubmit")}
        </Button>
      }
    >
      <Field label={t("admin.teamGroups.provider")} hint={t("admin.teamGroups.providerHint")}>
        <Select value={providerId} onChange={setProviderId}>
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
            </option>
          ))}
        </Select>
      </Field>
      <TextField
        ref={groupRef}
        label={t("admin.teamGroups.group")}
        hint={t("admin.teamGroups.groupHint")}
        autoComplete="off"
        value={group}
        onValueChange={(value) => {
          setGroup(value);
          setGroupError(undefined);
        }}
        error={groupError}
      />
      <p className="admin-section__lead">{t("admin.teamGroups.linkNote")}</p>
      {formError === null ? null : (
        <KitNotice tone="danger" role="alert">
          {formError}
        </KitNotice>
      )}
    </Dialog>
  );
}
