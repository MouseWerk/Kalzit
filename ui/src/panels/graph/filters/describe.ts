import type { Translate } from "../../../i18n/i18n";
import { type DateLocale, dateTimeFormat, languageOf } from "../../../lib/regionalFormat";
import { getTimeZone } from "../../../lib/timeSettings";
import {
  DEGREE_PROPERTY,
  type FilterCondition,
  type FilterTarget,
  type GraphFilter,
  LABEL_PROPERTY,
  TYPE_PROPERTY,
} from "./model";

/** Values a chip names before it counts the rest ("Nord, West +3"). */
const CHIP_VALUES = 3;

/**
 * How the filter bar writes numbers and times: in the UI's language, times as days in the
 * account's time zone (as the time bar does, so chip and bar name the same days).
 */
export interface FilterFormat {
  number: (value: number) => string;
  time: (value: number) => string;
}

export function filterFormat(dateLocale: DateLocale): FilterFormat {
  const number = new Intl.NumberFormat(languageOf(dateLocale), { maximumFractionDigits: 3 });
  const zone = getTimeZone();
  const day = dateTimeFormat(dateLocale, {
    dateStyle: "medium",
    ...(zone === null ? {} : { timeZone: zone }),
  });
  return { number: (v) => number.format(v), time: (v) => day.format(new Date(v)) };
}

/** The nodes or edges a filter is about: their label or type, or all of them. */
export function targetName(t: Translate, target: FilterTarget): string {
  if (target.kind === "node") return target.label ?? t("graphCanvas.filter.allNodes");
  return target.type ?? t("graphCanvas.filter.allEdges");
}

/** A property's name as the bar shows it; the label, type and degree in words. */
export function propertyName(t: Translate, property: string): string {
  if (property === LABEL_PROPERTY) return t("graphCanvas.filter.label");
  if (property === TYPE_PROPERTY) return t("graphCanvas.filter.type");
  if (property === DEGREE_PROPERTY) return t("graphCanvas.filter.degree");
  return property;
}

/** "Produkt · preis". */
export function filterName(t: Translate, filter: Pick<GraphFilter, "target" | "property">): string {
  return t("graphCanvas.filter.name", {
    target: targetName(t, filter.target),
    property: propertyName(t, filter.property),
  });
}

/** What a condition lets through, in words: "25 bis 200", "Nord, West", "1. März – 31. Mai". */
export function conditionText(
  t: Translate,
  format: FilterFormat,
  condition: FilterCondition,
): string {
  if (condition.kind === "values") {
    if (condition.values.length === 0) return t("graphCanvas.filter.values.none");
    const named = condition.values.slice(0, CHIP_VALUES).join(", ");
    const rest = condition.values.length - CHIP_VALUES;
    return rest > 0
      ? t("graphCanvas.filter.values.more", { values: named, count: format.number(rest) })
      : named;
  }
  const show = condition.kind === "range" ? format.number : format.time;
  const low = condition.kind === "range" ? condition.min : condition.from;
  const high = condition.kind === "range" ? condition.max : condition.to;
  if (low !== undefined && high !== undefined) {
    return t("graphCanvas.filter.range.between", { min: show(low), max: show(high) });
  }
  if (low !== undefined) return t("graphCanvas.filter.range.from", { min: show(low) });
  if (high !== undefined) return t("graphCanvas.filter.range.to", { max: show(high) });
  return t("graphCanvas.filter.range.all");
}
