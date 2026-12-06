import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { isApiError } from "../../../api/client";
import { Card, CardBody } from "../../../components/Card";
import { Field, Input } from "../../../components/Field";
import { Select } from "../../../components/Select";
import { useI18n } from "../../../i18n/i18n";
import { timeZones } from "../../../lib/timeSettings";
import { search } from "../../../shell/homeApi";
import { type Team, type TeamPatch, updateTeam } from "../api";
import type { useNotice } from "../components/Notice";
import { errorText } from "../errors";
import { TEAM_ERRORS } from "../errorTexts";

/** Dashboards offered as start dashboard, as on the account page. */
const START_CHOICES = 200;

/** The choice that stands for a start dashboard the caller may not open. */
const HIDDEN = "hidden";

type SettingField = "name" | "contactEmail" | "startDashboardId" | "timeZone";

/** The patch that puts back what `patch` changes. */
function undoPatch(patch: TeamPatch, team: Team): TeamPatch {
  const undo: TeamPatch = {};
  if (patch.name !== undefined) undo.name = team.name;
  if (patch.contactEmail !== undefined) undo.contactEmail = team.contactEmail ?? null;
  if (patch.timeZone !== undefined) undo.timeZone = team.timeZone ?? null;
  // A start dashboard the caller may not open is not named: undo leaves it alone rather than
  // clearing it.
  if (patch.startDashboardId !== undefined && team.startDashboardHidden !== true) {
    undo.startDashboardId = team.startDashboard?.id ?? null;
  }
  return undo;
}

/**
 * "Einstellungen" of a team (board Access084, frame 11; RG-42): its name, a contact address, and
 * the start dashboard and time zone for members who chose none themselves. Each change applies at
 * once and offers to undo it; a refused value shows at its field.
 */
export function TeamSettingsCard({
  orgId,
  team,
  notice,
  onChanged,
}: {
  orgId: string;
  team: Team;
  notice: ReturnType<typeof useNotice>;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [errors, setErrors] = useState<Partial<Record<SettingField, string>>>({});
  const dashboards = useQuery({
    queryKey: ["teamSettings", "dashboards", orgId],
    queryFn: ({ signal }) =>
      search(orgId, { q: "", kind: "dashboard", limit: START_CHOICES }, signal),
  });
  const change = useMutation({
    mutationFn: (input: { patch: TeamPatch; undo: boolean }) =>
      updateTeam(orgId, team.id, input.patch),
    onMutate: ({ patch }) => {
      setErrors((current) => {
        const next = { ...current };
        for (const key of Object.keys(patch) as SettingField[]) delete next[key];
        return next;
      });
    },
    onSuccess: async (_, { patch, undo }) => {
      await onChanged();
      const message = t(
        patch.name !== undefined ? "admin.teams.renamed" : "admin.teams.settings.saved",
        { name: patch.name ?? "" },
      );
      const back = undoPatch(patch, team);
      notice.show(
        undo || Object.keys(back).length === 0
          ? { message }
          : { message, undo: () => change.mutate({ patch: back, undo: true }) },
      );
    },
    onError: (error) => {
      const text = errorText(t, error, TEAM_ERRORS);
      const field = isApiError(error) ? error.field : undefined;
      if (
        field === "name" ||
        field === "contactEmail" ||
        field === "startDashboardId" ||
        field === "timeZone"
      ) {
        setErrors((current) => ({ ...current, [field]: text }));
      } else {
        notice.showError(text);
      }
    },
  });
  const apply = (patch: TeamPatch) => change.mutate({ patch, undo: false });

  const zones = timeZones();
  if (team.timeZone != null && !zones.includes(team.timeZone)) zones.unshift(team.timeZone);
  const start = team.startDashboard ?? null;
  const startChoices = (dashboards.data?.items ?? []).map((hit) => ({
    id: hit.id,
    label: [...hit.path, hit.title].join(" / "),
  }));
  if (start !== null && !startChoices.some((choice) => choice.id === start.id)) {
    startChoices.unshift({ id: start.id, label: start.title });
  }
  startChoices.sort((a, b) => a.label.localeCompare(b.label));

  return (
    <Card title={t("admin.teams.settings.title")}>
      <CardBody>
        <TextSetting
          label={t("admin.teams.name")}
          value={team.name}
          error={errors.name}
          busy={change.isPending}
          onCommit={(name) => apply({ name })}
        />
        <TextSetting
          label={t("admin.teams.settings.contactEmail")}
          type="email"
          value={team.contactEmail ?? ""}
          error={errors.contactEmail}
          busy={change.isPending}
          onCommit={(email) => apply({ contactEmail: email === "" ? null : email })}
        />
        <Field
          label={t("admin.teams.settings.startDashboard")}
          hint={t("admin.teams.settings.forMembers")}
          error={errors.startDashboardId}
        >
          <Select
            value={team.startDashboardHidden === true ? HIDDEN : (start?.id ?? "")}
            aria-disabled={change.isPending}
            onChange={(value) => {
              if (!change.isPending && value !== HIDDEN) {
                apply({ startDashboardId: value === "" ? null : value });
              }
            }}
          >
            <option value="">{t("admin.teams.settings.startDashboardNone")}</option>
            {team.startDashboardHidden === true ? (
              <option value={HIDDEN}>{t("admin.teams.settings.startDashboardHidden")}</option>
            ) : null}
            {startChoices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t("admin.teams.settings.timeZone")}
          hint={t("admin.teams.settings.forMembers")}
          error={errors.timeZone}
        >
          <Select
            value={team.timeZone ?? ""}
            aria-disabled={change.isPending}
            onChange={(value) => {
              if (!change.isPending) apply({ timeZone: value === "" ? null : value });
            }}
          >
            <option value="">{t("admin.teams.settings.timeZoneOrg")}</option>
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
        </Field>
      </CardBody>
    </Card>
  );
}

/** A text setting that applies when it is left or Enter is pressed, and only when it changed. */
function TextSetting({
  label,
  hint,
  type = "text",
  value,
  error,
  busy,
  onCommit,
}: {
  label: string;
  hint?: string;
  type?: "text" | "email";
  value: string;
  error: string | undefined;
  busy: boolean;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  // A value changed elsewhere (undo, another tab) replaces the draft.
  if (value !== shown) {
    setShown(value);
    setDraft(value);
  }
  const commit = () => {
    const next = draft.trim();
    if (!busy && next !== value) onCommit(next);
  };
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        commit();
      }}
    >
      <Field label={label} hint={hint} error={error}>
        <Input
          type={type}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
        />
      </Field>
    </form>
  );
}
