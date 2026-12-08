// How a time range reads in the picker's button and wherever a range is named (settings, Explore):
// apart from the picker, so naming a range does not load the picker's popover.
import type { Translate } from "../../i18n/i18n";
import { type DateLocale, dateTimeFormat } from "../../lib/regionalFormat";
import { getTimeSettings, zoneOption } from "../../lib/timeSettings";
import { isRelative, type Preset, presetOf, resolveTime, type TextRange } from "./timeRange";

export function presetLabel(t: Translate, preset: Preset): string {
  return t(preset.label);
}

/** One end as the user reads it: relative text as typed, absolute times in local format. */
function endLabel(text: string, dateLocale: DateLocale, zone: string | null): string {
  if (isRelative(text)) {
    return text;
  }
  const time = resolveTime(text, Date.now(), false, { ...getTimeSettings(), timeZone: zone });
  return time === null
    ? text
    : dateTimeFormat(dateLocale, {
        dateStyle: "short",
        timeStyle: "short",
        ...zoneOption(zone),
      }).format(time);
}

export function rangeLabel(
  t: Translate,
  dateLocale: DateLocale,
  range: TextRange,
  zone: string | null,
): string {
  const preset = presetOf(range);
  if (preset !== undefined) {
    return presetLabel(t, preset);
  }
  return `${endLabel(range.from, dateLocale, zone)} – ${endLabel(range.to, dateLocale, zone)}`;
}

/** The zone's offset from UTC now, as the browser writes it: "GMT+2". */
export function zoneOffset(dateLocale: DateLocale, zone: string | null): string {
  return (
    dateTimeFormat(dateLocale, { timeZoneName: "shortOffset", ...zoneOption(zone) })
      .formatToParts(Date.now())
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}
