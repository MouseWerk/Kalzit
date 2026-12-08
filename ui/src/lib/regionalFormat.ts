import { useSyncExternalStore } from "react";

/**
 * The regional format of dates and times, apart from the UI language: the person's choice
 * (account preferences), else the organization's default (`appearance.regional_format`), else the
 * browser's. Every date and time on screen goes through `dateTimeFormat` with the `dateLocale`
 * from `useI18n()`, never through `Intl.DateTimeFormat` or `toLocaleString` with the UI language
 * (guards.test.ts): an English UI may then show 05.12.2026 or 2026-12-05 instead of 12/5/2026.
 *
 * The order of day, month and year, the separators and the clock come from the format; month and
 * weekday names stay in the UI language.
 */

export const REGIONAL_FORMATS = ["iso", "de", "en-GB", "en-US"] as const;
export type RegionalFormat = (typeof REGIONAL_FORMATS)[number];

/**
 * A UI language with a regional format, as `useI18n()` hands it out (`en|de-DE`, `de|iso`). A
 * plain language (`de`) gets the regional format in effect now (`currentDateLocale`); only
 * components that read `dateLocale` from `useI18n()` are drawn anew when the format changes.
 */
export type DateLocale = string;

/** The locale whose layout each format borrows; ISO assembles its own. */
const LAYOUTS: Record<Exclude<RegionalFormat, "iso">, string> = {
  de: "de-DE",
  "en-GB": "en-GB",
  "en-US": "en-US",
};

let chosen: RegionalFormat | null = null;
let fallback: RegionalFormat | null = null;
let current: RegionalFormat | null = null;
let shownDefault: RegionalFormat | null = null;
const listeners = new Set<() => void>();

function recompute(): void {
  const next = chosen ?? fallback;
  if (next === current && fallback === shownDefault) {
    return;
  }
  current = next;
  shownDefault = fallback;
  for (const listener of listeners) {
    listener();
  }
}

/** Reads a stored value: one of the formats, or null (`browser`, unknown, missing). */
export function regionalFormatOf(value: unknown): RegionalFormat | null {
  return REGIONAL_FORMATS.find((format) => format === value) ?? null;
}

/** The person's choice; null follows the organization's default. */
export function setRegionalFormat(format: RegionalFormat | null): void {
  chosen = format;
  recompute();
}

/** The organization's (or server's) default; null is the browser's. */
export function setDefaultRegionalFormat(format: RegionalFormat | null): void {
  fallback = format;
  recompute();
}

/** The format in effect; null is the browser's. */
export function getRegionalFormat(): RegionalFormat | null {
  return current;
}

export function subscribeRegionalFormat(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The organization's (or server's) default in effect; null is the browser's. */
export function getDefaultRegionalFormat(): RegionalFormat | null {
  return shownDefault;
}

/** The default for the account page's "Default (...)" choice; it renders again on a change. */
export function useDefaultRegionalFormat(): RegionalFormat | null {
  return useSyncExternalStore(
    subscribeRegionalFormat,
    getDefaultRegionalFormat,
    getDefaultRegionalFormat,
  );
}

/** A fixed moment (5 December 2026, 14:30 UTC) as a format writes it, for the choices' labels. */
export function regionalExample(language: string, format: RegionalFormat | null): string {
  return dateTimeFormat(dateLocaleFor(language, format), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(Date.UTC(2026, 11, 5, 14, 30));
}

/** The browser's own regional format: its first preferred language. */
export function browserLocale(): string {
  const preferred =
    typeof navigator === "undefined" ? undefined : (navigator.languages?.[0] ?? navigator.language);
  return preferred !== undefined && preferred !== ""
    ? preferred
    : new Intl.DateTimeFormat().resolvedOptions().locale;
}

/** The date locale of a UI language in a format (null: the browser's). */
export function dateLocaleFor(language: string, format: RegionalFormat | null): DateLocale {
  if (format === "iso") {
    return `${language}|iso`;
  }
  return `${language}|${format === null ? browserLocale() : LAYOUTS[format]}`;
}

/**
 * For shared formatters that are handed a plain language by code that formats numbers with it
 * too (panel values, units, axes): the language in the regional format in effect now, as they
 * read the time zone in effect now. A full date locale stays as it is.
 */
export function currentDateLocale(locale: DateLocale): DateLocale {
  return locale.includes("|") ? locale : dateLocaleFor(locale, current);
}

/** The UI language of a date locale, for the numbers next to its dates. */
export function languageOf(locale: DateLocale): string {
  return split(locale).names;
}

function split(locale: DateLocale): { names: string; layout: string } {
  const bar = locale.indexOf("|");
  return bar < 0
    ? { names: locale, layout: locale }
    : { names: locale.slice(0, bar), layout: locale.slice(bar + 1) };
}

function base(tag: string): string {
  return tag.split("-")[0]?.toLowerCase() ?? tag;
}

/** Parts named in words, taken from the UI language; numbers and order stay the format's. */
const NAMED = new Set<Intl.DateTimeFormatPartTypes>([
  "weekday",
  "month",
  "era",
  "dayPeriod",
  "timeZoneName",
]);

const hasDigits = (value: string) => /\d/.test(value);

/** Layout of one locale with the names of another (an English UI in the German layout). */
class NamedFormat extends Intl.DateTimeFormat {
  readonly #names: Intl.DateTimeFormat;

  constructor(layout: string, names: string, options: Intl.DateTimeFormatOptions) {
    super(layout, options);
    this.#names = new Intl.DateTimeFormat(names, options);
    // `format` is bound on Intl formats, so it may be passed around like theirs.
    Object.defineProperty(this, "format", { value: this.format.bind(this) });
  }

  override formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] {
    const parts = super.formatToParts(date);
    const names = new Map<string, string>();
    for (const part of this.#names.formatToParts(date)) {
      if (NAMED.has(part.type) && !hasDigits(part.value)) {
        names.set(part.type, part.value);
      }
    }
    return parts.map((part) => {
      const name = names.get(part.type);
      // A month the layout writes as a number stays a number.
      return name !== undefined && !hasDigits(part.value) ? { ...part, value: name } : part;
    });
  }

  override format(date?: Date | number): string {
    return this.formatToParts(date)
      .map((part) => part.value)
      .join("");
  }
}

/** The components a date or time style stands for, for the ISO layout. */
function expand(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  const { dateStyle, timeStyle, ...rest } = options;
  const out: Intl.DateTimeFormatOptions = { ...rest };
  if (dateStyle === "short" || dateStyle === "medium") {
    Object.assign(out, { year: "numeric", month: "2-digit", day: "2-digit" });
  } else if (dateStyle === "long") {
    Object.assign(out, { year: "numeric", month: "long", day: "numeric" });
  } else if (dateStyle === "full") {
    Object.assign(out, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  }
  if (timeStyle !== undefined) {
    Object.assign(out, { hour: "2-digit", minute: "2-digit" });
    if (timeStyle !== "short") out.second = "2-digit";
    if (timeStyle === "long" || timeStyle === "full") out.timeZoneName = "short";
  }
  if (
    out.year === undefined &&
    out.month === undefined &&
    out.day === undefined &&
    out.weekday === undefined &&
    out.hour === undefined &&
    out.minute === undefined &&
    out.second === undefined
  ) {
    // `Date.toLocaleString` without options: date and time.
    Object.assign(out, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }
  return out;
}

const isNumeric = (style: string | undefined) =>
  style === undefined || style === "numeric" || style === "2-digit";

/**
 * ISO 8601 (2026-12-05 14:30): year, month and day joined by hyphens, a 24-hour clock. A month in
 * words keeps the order of the Swedish layout (5 Dec 2026), which is ISO's closest written form.
 */
class IsoFormat extends Intl.DateTimeFormat {
  readonly #values: Intl.DateTimeFormat;
  readonly #names: Intl.DateTimeFormat;
  readonly #options: Intl.DateTimeFormatOptions;

  constructor(names: string, options: Intl.DateTimeFormatOptions) {
    const { hour12: _twelve, ...expanded } = expand(options);
    const words = !isNumeric(expanded.month);
    const values: Intl.DateTimeFormatOptions =
      expanded.hour === undefined ? expanded : { ...expanded, hourCycle: "h23" };
    super(words ? "sv-SE" : "en-US", values);
    this.#options = expanded;
    this.#values = words
      ? new NamedFormat("sv-SE", names, values)
      : new Intl.DateTimeFormat("en-US", {
          ...values,
          ...(expanded.month !== undefined ? { month: "2-digit" } : {}),
          ...(expanded.day !== undefined ? { day: "2-digit" } : {}),
          ...(expanded.hour !== undefined ? { hour: "2-digit" } : {}),
          ...(expanded.minute !== undefined ? { minute: "2-digit" } : {}),
          ...(expanded.second !== undefined ? { second: "2-digit" } : {}),
        });
    this.#names = new Intl.DateTimeFormat(names, options);
    Object.defineProperty(this, "format", { value: this.format.bind(this) });
  }

  override formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] {
    const raw = this.#values.formatToParts(date);
    if (!isNumeric(this.#options.month)) {
      return raw;
    }
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      raw.find((part) => part.type === type)?.value;
    const named = (type: Intl.DateTimeFormatPartTypes) =>
      this.#names.formatToParts(date).find((part) => part.type === type)?.value ?? value(type);
    const out: Intl.DateTimeFormatPart[] = [];
    const push = (type: Intl.DateTimeFormatPartTypes, text: string | undefined) => {
      if (text !== undefined) out.push({ type, value: text });
    };
    const day = (["year", "month", "day"] as const).filter((t) => value(t) !== undefined);
    const time = (["hour", "minute", "second"] as const).filter((t) => value(t) !== undefined);
    if (this.#options.weekday !== undefined) {
      push("weekday", named("weekday"));
      if (day.length + time.length > 0) push("literal", " ");
    }
    day.forEach((type, i) => {
      if (i > 0) push("literal", "-");
      push(type, value(type));
    });
    if (day.length > 0 && time.length > 0) push("literal", " ");
    time.forEach((type, i) => {
      if (i > 0) push("literal", ":");
      push(type, type === "hour" ? value(type)?.padStart(2, "0") : value(type));
    });
    if (value("fractionalSecond") !== undefined) {
      push("literal", ".");
      push("fractionalSecond", value("fractionalSecond"));
    }
    if (value("timeZoneName") !== undefined) {
      push("literal", " ");
      push("timeZoneName", named("timeZoneName"));
    }
    return out;
  }

  override format(date?: Date | number): string {
    return this.formatToParts(date)
      .map((part) => part.value)
      .join("");
  }
}

/**
 * The formatter for dates and times on screen: `locale` is `dateLocale` from `useI18n()` (a plain
 * language gets the format in effect now), the options those of `Intl.DateTimeFormat`.
 */
export function dateTimeFormat(
  locale: DateLocale,
  options: Intl.DateTimeFormatOptions = {},
): Intl.DateTimeFormat {
  const { names, layout } = split(currentDateLocale(locale));
  if (layout === "iso") {
    return new IsoFormat(names, options);
  }
  if (base(names) === base(layout)) {
    return new Intl.DateTimeFormat(layout, options);
  }
  return new NamedFormat(layout, names, options);
}

/**
 * One date as `Date.toLocaleString` would write it (date and time, or what `options` ask for),
 * in the regional format.
 */
export function formatDateTime(
  locale: DateLocale,
  value: Date | number,
  options?: Intl.DateTimeFormatOptions,
): string {
  const ms = typeof value === "number" ? value : value.getTime();
  const all: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  };
  const asked =
    options === undefined ||
    !(
      "dateStyle" in options ||
      "timeStyle" in options ||
      "year" in options ||
      "month" in options ||
      "day" in options ||
      "weekday" in options ||
      "hour" in options ||
      "minute" in options ||
      "second" in options
    )
      ? { ...all, ...options }
      : options;
  return dateTimeFormat(locale, asked).format(ms);
}
