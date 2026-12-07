import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { isApiError } from "../../../api/client";
import { Card } from "../../../components/Card";
import { Input } from "../../../components/Field";
import { Select } from "../../../components/Select";
import { useI18n } from "../../../i18n/i18n";
import { timeZones } from "../../../lib/timeSettings";
import { search } from "../../../shell/homeApi";
import { RowFrame } from "../../settings/rows";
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
 * once and offers to undo it; a refused value shows at its field. Each setting is a row as on the
 * settings pages: its name and hint on the left, a control of the settings width on the right.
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
      <SettingRow
        label={t("admin.teams.settings.startDashboard")}
        hint={t("admin.teams.settings.forMembers")}
        error={errors.startDashboardId}
      >
        {(labelled) => (
          <Select
            {...labelled}
            className="settings-select"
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
        )}
      </SettingRow>
      <SettingRow
        label={t("admin.teams.settings.timeZone")}
        hint={t("admin.teams.settings.forMembers")}
        error={errors.timeZone}
      >
        {(labelled) => (
          <Select
            {...labelled}
            className="settings-select"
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
        )}
      </SettingRow>
    </Card>
  );
}

/** What a setting's control carries: its name (the row's title), hint and error, and validity. */
interface Labelled {
  "aria-labelledby": string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

/**
 * One setting of the card as a row of the settings pages: the title names the control, the hint
 * and an error describe it.
 */
function SettingRow({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error: string | undefined;
  children: (labelled: Labelled) => ReactNode;
}) {
  const id = useId();
  const titleId = `${id}-title`;
  const errorId = `${id}-error`;
  const described = [
    hint === undefined ? null : `${titleId}-description`,
    error === undefined ? null : errorId,
  ].filter((part): part is string => part !== null);
  const labelled: Labelled = {
    "aria-labelledby": titleId,
    ...(described.length === 0 ? {} : { "aria-describedby": described.join(" ") }),
    ...(error === undefined ? {} : { "aria-invalid": true }),
  };
  return (
    <RowFrame
      id={id}
      title={label}
      titleId={titleId}
      description={hint ?? null}
      error={error}
      errorId={errorId}
      found={false}
    >
      {children(labelled)}
    </RowFrame>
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
    <SettingRow label={label} hint={hint} error={error}>
      {(labelled) => (
        <form
          className="settings-field"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            commit();
          }}
        >
          <Input
            {...labelled}
            className="settings-input"
            type={type}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
          />
        </form>
      )}
    </SettingRow>
  );
}
