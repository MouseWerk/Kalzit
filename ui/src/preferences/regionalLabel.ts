import type { Translate } from "../i18n/i18n";
import { type RegionalFormat, regionalExample } from "../lib/regionalFormat";

/** A regional format by name with an example in it ("English, UK (05/12/2026, 14:30)"). */
export function regionalLabel(
  t: Translate,
  language: string,
  format: RegionalFormat | null,
): string {
  const example = regionalExample(language, format);
  return t(`settings.regionalFormat.${format ?? "browser"}`, { example });
}
