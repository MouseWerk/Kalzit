import { createContext, useContext } from "react";
import { type DateLocale, formatDateTime } from "../lib/regionalFormat";
import { getTimeZone, zoneOption } from "../lib/timeSettings";

/**
 * Annotations a time panel draws on its time axis. The dashboard provides them around each panel
 * (manual ones and those of annotation queries); a panel without a provider draws none. Panels
 * read them here instead of through their props, so every panel type with a time axis can show
 * them without a change to the panel contract.
 */
export interface PanelAnnotation {
  key: string;
  time: number;
  /** Set for a span. */
  timeEnd: number | null;
  text: string;
  tags: readonly string[];
  /** 1 to 8: an entry of the chart palette; none draws the neutral annotation color. */
  color?: number | undefined;
  /** A day without a time of day: drawn at its midnight and read as "all day". */
  allDay?: boolean | undefined;
  /** Where the annotation comes from (an http or https address of its source, a query's `link`). */
  link?: string | undefined;
}

/**
 * When an annotation is, as text: a day without a time of day as its date followed by `allDay`,
 * otherwise date and time, both on the dashboard's wall clock (the zone `dayStarts` puts a day
 * in), so a day never reads as the day before in a browser west of it.
 */
export function annotationWhen(
  mark: Pick<PanelAnnotation, "time" | "allDay">,
  /** `dateLocale` from `useI18n()`: the regional format. */
  dateLocale: DateLocale,
  allDay: string,
  zone: string | null = getTimeZone(),
): string {
  return mark.allDay === true
    ? `${formatDateTime(dateLocale, mark.time, dayOnly(zone))}, ${allDay}`
    : formatDateTime(dateLocale, mark.time, zoneOption(zone));
}

/** A date without a time of day, as `toLocaleDateString` writes it. */
function dayOnly(zone: string | null): Intl.DateTimeFormatOptions {
  return { year: "numeric", month: "numeric", day: "numeric", ...zoneOption(zone) };
}

/** The end of a span as text, a day or a time like its start (`annotationWhen`). */
export function annotationEnd(
  mark: Pick<PanelAnnotation, "timeEnd" | "allDay">,
  /** `dateLocale` from `useI18n()`: the regional format. */
  dateLocale: DateLocale,
  zone: string | null = getTimeZone(),
): string {
  if (mark.timeEnd === null) return "";
  return mark.allDay === true
    ? formatDateTime(dateLocale, mark.timeEnd, dayOnly(zone))
    : formatDateTime(dateLocale, mark.timeEnd, zoneOption(zone));
}

export interface PanelAnnotations {
  marks: readonly PanelAnnotation[];
  /** Opens one annotation (to read, or to change for those who may). */
  onOpen: (mark: PanelAnnotation) => void;
  /** Present for those who may write: adds one at a time on the axis. */
  onAdd?: ((time: number) => void) | undefined;
}

export const PanelAnnotationsContext = createContext<PanelAnnotations | null>(null);

export function usePanelAnnotations(): PanelAnnotations | null {
  return useContext(PanelAnnotationsContext);
}
