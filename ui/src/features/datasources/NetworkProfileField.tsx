import { useQuery } from "@tanstack/react-query";
import { Field } from "../../components/Field";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n/i18n";
import { useCurrentOrg } from "../../org/useOrg";
import { DIRECT, getOrgProfiles, orgNetworkKey, STANDARD } from "../settings/networkApi";

/** Kinds that read files on the server: they never leave it, so they have no field. */
const LOCAL_KINDS = ["file", "sqlite"];

/**
 * "Verbindung über" (board Network086, frame 7): the network profile a source goes out through,
 * among those the server released for the organization; Direct is the default and always there.
 * Kinds with their own driver show the field turned off with the reason (D7).
 */
export function NetworkProfileField({
  kind,
  value,
  error,
  disabled,
  onChange,
}: {
  kind: string;
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const org = useCurrentOrg();
  const orgId = org?.id ?? "";
  const profiles = useQuery({
    queryKey: orgNetworkKey(orgId),
    queryFn: () => getOrgProfiles(orgId),
    enabled: orgId !== "" && !LOCAL_KINDS.includes(kind),
    staleTime: 60_000,
  });
  if (LOCAL_KINDS.includes(kind)) {
    return null;
  }
  const supported = profiles.data?.sourceKinds.includes(kind) ?? true;
  const chosen = value === "" ? DIRECT : value;
  const list = profiles.data?.profiles ?? [];
  const known = list.some((profile) => profile.id === chosen);
  const name = (profile: { id: string; name: string }) =>
    profile.id === DIRECT
      ? t("datasources.network.direct")
      : profile.id === STANDARD
        ? t("datasources.network.standard")
        : profile.name;
  return (
    <Field
      label={t("datasources.settings.networkProfile")}
      hint={supported ? t("datasources.network.hint") : t("datasources.network.unsupported")}
      error={error}
    >
      <Select
        value={supported ? chosen : DIRECT}
        disabled={disabled || !supported || profiles.data === undefined}
        onChange={(next) => onChange(next === DIRECT ? "" : next)}
      >
        {list.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.id === DIRECT
              ? t("datasources.network.defaultMark", { name: name(profile) })
              : profile.host === ""
                ? name(profile)
                : `${name(profile)} · ${profile.host}`}
          </option>
        ))}
        {known || chosen === DIRECT ? null : (
          <option value={chosen}>{t("datasources.network.notShared", { id: chosen })}</option>
        )}
        {list.length === 0 ? (
          <option value={DIRECT}>{t("datasources.network.direct")}</option>
        ) : null}
      </Select>
    </Field>
  );
}
