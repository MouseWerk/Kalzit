import { afterEach, describe, expect, it } from "vitest";
import {
  dateLocaleFor,
  dateTimeFormat,
  formatDateTime,
  getRegionalFormat,
  setDefaultRegionalFormat,
  setRegionalFormat,
} from "./regionalFormat";

// 2026-12-05 14:30:07 in Berlin.
const MS = Date.UTC(2026, 11, 5, 13, 30, 7);
const BERLIN = { timeZone: "Europe/Berlin" } as const;

describe("dateTimeFormat", () => {
  it("writes an English UI in each regional format", () => {
    const short = { dateStyle: "short", timeStyle: "short", ...BERLIN } as const;
    expect(dateTimeFormat(dateLocaleFor("en", "iso"), short).format(MS)).toBe("2026-12-05 14:30");
    expect(dateTimeFormat(dateLocaleFor("en", "de"), short).format(MS)).toBe("05.12.26, 14:30");
    expect(dateTimeFormat(dateLocaleFor("en", "en-GB"), short).format(MS)).toBe(
      "05/12/2026, 14:30",
    );
    expect(dateTimeFormat(dateLocaleFor("en", "en-US"), short).format(MS)).toBe("12/5/26, 2:30 PM");
  });

  it("keeps month and weekday names in the UI language", () => {
    const full = { dateStyle: "full", ...BERLIN } as const;
    expect(dateTimeFormat(dateLocaleFor("en", "de"), full).format(MS)).toBe(
      "Saturday, 5. December 2026",
    );
    expect(dateTimeFormat(dateLocaleFor("de", "en-GB"), full).format(MS)).toBe(
      "Samstag, 5 Dezember 2026",
    );
    const month = { month: "short", year: "numeric", ...BERLIN } as const;
    expect(dateTimeFormat(dateLocaleFor("en", "iso"), month).format(MS)).toBe("Dec 2026");
  });

  it("leaves a month the layout writes as a number a number", () => {
    expect(
      dateTimeFormat(dateLocaleFor("en", "de"), { dateStyle: "medium", ...BERLIN }).format(MS),
    ).toBe("05.12.2026");
  });

  it("writes ISO with hyphens and a 24-hour clock, whatever the options", () => {
    const iso = dateLocaleFor("de", "iso");
    expect(dateTimeFormat(iso, { dateStyle: "medium", ...BERLIN }).format(MS)).toBe("2026-12-05");
    expect(dateTimeFormat(iso, { day: "2-digit", month: "2-digit", ...BERLIN }).format(MS)).toBe(
      "12-05",
    );
    expect(dateTimeFormat(iso, { timeStyle: "medium", hour12: true, ...BERLIN }).format(MS)).toBe(
      "14:30:07",
    );
    expect(formatDateTime(iso, Date.UTC(2026, 0, 2, 23, 5, 0), { timeZone: "UTC" })).toBe(
      "2026-01-02 23:05:00",
    );
    expect(
      dateTimeFormat(iso, { weekday: "short", dateStyle: undefined, ...BERLIN }).format(MS),
    ).toBe("Sa");
  });

  it("formats a plain language in the regional format in effect", () => {
    setRegionalFormat("de");
    expect(formatDateTime("en", MS, { dateStyle: "short", ...BERLIN })).toBe("05.12.26");
    setRegionalFormat("iso");
    expect(formatDateTime("de", MS, { dateStyle: "short", ...BERLIN })).toBe("2026-12-05");
    setRegionalFormat(null);
    // Like the browser, which is the UI language in the tests.
    expect(formatDateTime("en", MS, BERLIN)).toBe(new Date(MS).toLocaleString("en", BERLIN));
  });

  it("can be passed around like an Intl format", () => {
    const format = dateTimeFormat(dateLocaleFor("en", "de"), { dateStyle: "medium", ...BERLIN });
    expect([MS].map(format.format)).toEqual(["05.12.2026"]);
    expect(format).toBeInstanceOf(Intl.DateTimeFormat);
    expect(format.resolvedOptions().timeZone).toBe("Europe/Berlin");
  });
});

describe("regional format setting", () => {
  afterEach(() => {
    setRegionalFormat(null);
    setDefaultRegionalFormat(null);
  });

  it("takes the person's choice, else the organization's default, else the browser's", () => {
    expect(getRegionalFormat()).toBeNull();
    setDefaultRegionalFormat("de");
    expect(getRegionalFormat()).toBe("de");
    setRegionalFormat("iso");
    expect(getRegionalFormat()).toBe("iso");
    setRegionalFormat(null);
    expect(getRegionalFormat()).toBe("de");
  });
});
