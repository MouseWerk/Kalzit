import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { Card } from "../../../components/Card";
import { Field } from "../../../components/Field";
import { List, Row } from "../../../components/List";
import { Select } from "../../../components/Select";
import { useI18n } from "../../../i18n/i18n";
import {
  adminKeys,
  changeMemberRole,
  fetchTeam,
  getRoleHolders,
  type Role,
  setTeamRoles,
  updateServiceAccount,
} from "../api";
import { holdsAll, roleLabel } from "../catalog";
import { ConfirmDialog } from "../components/Dialog";
import { Notice, useNotice } from "../components/Notice";
import { LoadState } from "../components/Section";
import { errorText } from "../errors";
import { MEMBER_ERRORS, TEAM_ERRORS } from "../errorTexts";
import type { AdminAccess } from "../sections";

type Kind = "member" | "team" | "serviceAccount";

interface Holder {
  kind: Kind;
  id: string;
  name: string;
}

const KIND_TEXT = {
  member: "admin.roles.holders.member",
  team: "admin.roles.holders.team",
  serviceAccount: "admin.roles.holders.serviceAccount",
} as const;

/** The permission that changing a holder of each kind needs. */
const KIND_PERMISSION = {
  member: "users:write",
  team: "teams:write",
  serviceAccount: "serviceaccounts:write",
} as const;

/**
 * "Wer hat diese Rolle" (board Access084, frame 13, RG-43): the members, teams and service
 * accounts holding a role. Several picked and "Auswahl umstellen…" give them another role; each
 * change goes through the same server guards as a change of one, and the result names what was
 * refused.
 */
export function RoleHolders({
  role,
  roles,
  access,
}: {
  role: Role;
  roles: Role[];
  access: AdminAccess;
}) {
  const { t } = useI18n();
  const orgId = access.orgId ?? "";
  const queryClient = useQueryClient();
  const notice = useNotice();
  const holders = useQuery({
    queryKey: [...adminKeys.org(orgId), "role-holders", role.id],
    queryFn: () => getRoleHolders(orgId, role.id),
  });
  const [picked, setPicked] = useState<string[]>([]);
  const [moving, setMoving] = useState(false);
  const targets = roles.filter(
    (candidate) =>
      candidate.id !== role.id &&
      candidate.id !== "owner" &&
      holdsAll(access.has, candidate.permissions),
  );
  const [target, setTarget] = useState(targets[0]?.id ?? "");

  const rows: Holder[] =
    holders.data === undefined
      ? []
      : [
          ...(holders.data.members ?? []).map((m) => ({ kind: "member" as const, ...m })),
          ...holders.data.teams.map((team) => ({ kind: "team" as const, ...team })),
          ...holders.data.serviceAccounts.map((sa) => ({ kind: "serviceAccount" as const, ...sa })),
        ];
  const keyOf = (holder: Holder) => `${holder.kind}:${holder.id}`;
  const canChange = (holder: Holder) =>
    access.has(KIND_PERMISSION[holder.kind]) && !(holder.kind === "member" && role.id === "owner");
  const chosen = rows.filter((holder) => picked.includes(keyOf(holder)));

  const move = useMutation({
    mutationFn: async (input: { holders: Holder[]; to: string }) => {
      const refused: { name: string; text: string }[] = [];
      for (const holder of input.holders) {
        try {
          if (holder.kind === "member") {
            await changeMemberRole(orgId, holder.id, input.to);
          } else if (holder.kind === "serviceAccount") {
            await updateServiceAccount(orgId, holder.id, { role: input.to });
          } else {
            const team = await fetchTeam(orgId, holder.id);
            const next = team.roles.filter((key) => key !== role.id);
            await setTeamRoles(
              orgId,
              holder.id,
              next.includes(input.to) ? next : [...next, input.to],
            );
          }
        } catch (error) {
          const texts = holder.kind === "team" ? TEAM_ERRORS : MEMBER_ERRORS;
          refused.push({ name: holder.name, text: errorText(t, error, texts) });
        }
      }
      return { moved: input.holders.length - refused.length, refused };
    },
    onSettled: async () => {
      setMoving(false);
      setPicked([]);
      await queryClient.invalidateQueries({ queryKey: adminKeys.org(orgId) });
    },
    onSuccess: ({ moved, refused }) => {
      const message = t("admin.roles.holders.moved", { count: moved });
      if (refused.length === 0) {
        notice.show({ message });
        return;
      }
      notice.showError(
        `${message} ${t("admin.roles.holders.refused", {
          list: refused.map((entry) => `${entry.name}: ${entry.text}`).join("; "),
        })}`,
      );
    },
  });

  const counts =
    holders.data === undefined
      ? null
      : t("admin.roles.holders.summary", {
          members: holders.data.memberCount + holders.data.serviceAccounts.length,
          teams: holders.data.teams.length,
        });

  return (
    <Card
      title={t("admin.roles.holders.title")}
      headerEnd={
        rows.some(canChange) && targets.length > 0 ? (
          <Button
            aria-disabled={chosen.length === 0 || move.isPending}
            onClick={() => {
              if (chosen.length > 0 && !move.isPending) {
                setTarget(targets[0]?.id ?? "");
                setMoving(true);
              }
            }}
          >
            {t("admin.roles.holders.move")}
          </Button>
        ) : null
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {holders.data === undefined ? (
        <div className="admin-card__body">
          <LoadState error={holders.error} onRetry={() => void holders.refetch()} />
        </div>
      ) : rows.length === 0 && holders.data.memberCount === 0 ? (
        <div className="admin-card__body">
          <p className="admin-empty">{t("admin.roles.holders.none")}</p>
        </div>
      ) : (
        <>
          <List label={t("admin.roles.holders.title")} flush>
            {rows.map((holder) => {
              const key = keyOf(holder);
              const changeable = canChange(holder);
              return (
                <Row
                  key={key}
                  leading={
                    changeable ? (
                      <input
                        type="checkbox"
                        aria-label={t("admin.roles.holders.pick", { name: holder.name })}
                        checked={picked.includes(key)}
                        onChange={() =>
                          setPicked(
                            picked.includes(key)
                              ? picked.filter((entry) => entry !== key)
                              : [...picked, key],
                          )
                        }
                      />
                    ) : null
                  }
                  title={holder.name}
                  actions={<Badge>{t(KIND_TEXT[holder.kind])}</Badge>}
                />
              );
            })}
          </List>
          <div className="admin-card__body">
            {holders.data.members === null && holders.data.memberCount > 0 ? (
              <p className="admin-section__lead">{t("admin.read.namesHint")}</p>
            ) : null}
            <p className="admin-table__muted">{counts}</p>
          </div>
        </>
      )}
      <ConfirmDialog
        open={moving}
        title={t("admin.roles.holders.moveTitle", { count: chosen.length })}
        confirmLabel={t("admin.roles.holders.moveConfirm")}
        busy={move.isPending}
        onClose={() => setMoving(false)}
        onConfirm={() => {
          if (target !== "" && !move.isPending) {
            move.mutate({ holders: chosen, to: target });
          }
        }}
      >
        <Field label={t("admin.roles.moveTo")}>
          <Select value={target} onChange={setTarget}>
            {targets.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {roleLabel(t, candidate.id, roles)}
              </option>
            ))}
          </Select>
        </Field>
        <p>{t("admin.roles.holders.moveText")}</p>
      </ConfirmDialog>
    </Card>
  );
}
