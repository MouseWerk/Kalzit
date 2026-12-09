import { useQuery } from "@tanstack/react-query";
import { Field } from "../../components/Field";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n/i18n";
import { DIRECT, getOrgProfiles, orgNetworkKey, STANDARD } from "../settings/networkApi";

/**
 * "Verbindung über" of a contact point (board Network086, frame 7): empty follows Alerting on the
 * server (D8); otherwise one of the profiles released for the organization.
 */
export function ContactNetworkField({
  orgId,
  value,
  onChange,
}: {
  orgId: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const profiles = useQuery({
    queryKey: orgNetworkKey(orgId),
    queryFn: () => getOrgProfiles(orgId),
    enabled: orgId !== "",
    staleTime: 60_000,
  });
  const list = profiles.data?.profiles ?? [];
  const name = (profile: { id: string; name: string }) =>
    profile.id === DIRECT
      ? t("alerting.contact.networkDirect")
      : profile.id === STANDARD
        ? t("alerting.contact.networkStandard")
        : profile.name;
  // Alerting's own profile, by id: the built-in ones in the UI's words, any other by the name the
  // server sends with it, which it sends only for a profile released for the organization;
  // otherwise a neutral "Server-Standard".
  const fallback = profiles.data?.alertingDefault ?? STANDARD;
  const fallbackName = name({
    id: fallback,
    name: profiles.data?.alertingDefaultName || t("alerting.contact.networkServerDefault"),
  });
  const known = value === "" || list.some((profile) => profile.id === value);
  return (
    <Field label={t("alerting.contact.network")} hint={t("alerting.contact.networkHint")}>
      <Select value={value} disabled={profiles.data === undefined} onChange={onChange}>
        <option value="">
          {t("alerting.contact.networkLikeAlerting", { name: fallbackName })}
        </option>
        {list.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.host === "" ? name(profile) : `${name(profile)} · ${profile.host}`}
          </option>
        ))}
        {known ? null : <option value={value}>{value}</option>}
      </Select>
    </Field>
  );
}
