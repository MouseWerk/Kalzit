import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import { setTimeZone } from "../../../lib/timeSettings";
import { evaluateFilters, filterCatalog } from "../filters/evaluate";
import { EMPTY_FILTERS, type GraphFilterSet, readFilterSet } from "../filters/model";
import { readTimeAs, validTimeFormat } from "../filters/timeFormat";
import type { LabelFrame } from "../labelRoom";
import { buildGraphModel } from "../model";
import type { CanvasTarget } from "../SigmaCanvas";
import {
  addUnits,
  autoUnit,
  binStarts,
  dayEnd,
  dayInput,
  dayOfInput,
  floorTo,
  unitFor,
} from "./calendar";
import {
  drawnRoom,
  EDGE_SIGN_MIN_FREE,
  EDGE_SIGN_OFFSET,
  EDGE_SIGN_PX,
  edgeSignAt,
  frameRoom,
  signRoom,
  stageShift,
} from "./DiffMarks";
import { DIFF, timeDiff } from "./diff";
import {
  activeSource,
  barFilterOf,
  barRange,
  defaultSource,
  EMPTY_TIME_BAR,
  lifetimePairs,
  looksChanged,
  readTimeBar,
  sameTimeBar,
  sourceKey,
  suggestedLifetimes,
  type TimeSource,
  withBarRange,
  withDefaultSource,
  writeTimeBar,
} from "./model";
import { timeBins, timeSeries } from "./series";
import { firstOf, moveEnd, playLength, playPosition, playStep, shift, snap, stepMs } from "./steps";

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);

/**
 * A small shop over a year: customers who bought products (KAUFT · am), products with a lifetime
 * (gueltig_ab to gueltig_bis), one customer changed in summer.
 */
const SHOP: GraphSet = {
  nodes: [
    { id: "c1", labels: ["Kunde"], properties: { name: "Lea", geaendert_am: "2026-06-12" } },
    { id: "c2", labels: ["Kunde"], properties: { name: "Tom" } },
    {
      id: "p1",
      labels: ["Produkt"],
      properties: { name: "Abo", gueltig_ab: "2025-12-01", gueltig_bis: "2026-06-30" },
    },
    { id: "p2", labels: ["Produkt"], properties: { name: "Sensor", gueltig_ab: "2026-07-01" } },
    { id: "p3", labels: ["Produkt"], properties: { name: "Lizenz" } },
    {
      id: "p4",
      labels: ["Produkt"],
      properties: { name: "Kaputt", gueltig_ab: "2026-05-01", gueltig_bis: "2026-04-01" },
    },
  ],
  edges: [
    { id: "e1", type: "KAUFT", from: "c1", to: "p1", properties: { am: "2026-01-15" } },
    { id: "e2", type: "KAUFT", from: "c1", to: "p3", properties: { am: "2026-03-02" } },
    { id: "e3", type: "KAUFT", from: "c2", to: "p3", properties: { am: "2026-05-20" } },
    { id: "e4", type: "KAUFT", from: "c2", to: "p2", properties: { am: "2026-08-01" } },
    { id: "e5", type: "KAUFT", from: "c2", to: "p3", properties: { am: "bald" } },
  ],
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
};

const model = () => buildGraphModel([SHOP], { nodeLimit: 100, caption: "name" });

const PLACED: TimeSource = { target: { kind: "edge", type: "KAUFT" }, property: "am" };
const LIFE: TimeSource = {
  target: { kind: "node", label: "Produkt" },
  property: "gueltig_ab",
  until: "gueltig_bis",
};

beforeEach(() => setTimeZone("UTC"));
afterEach(() => setTimeZone(null));

describe("calendar steps", () => {
  it("floors to days, weeks, months, quarters and years", () => {
    const at = Date.UTC(2026, 4, 20, 15, 30);
    expect(floorTo(at, "day")).toBe(day(2026, 5, 20));
    expect(floorTo(at, "month")).toBe(day(2026, 5, 1));
    expect(floorTo(at, "quarter")).toBe(day(2026, 4, 1));
    expect(floorTo(at, "year")).toBe(day(2026, 1, 1));
    // 20 May 2026 is a Wednesday; the week starts on the account's first day.
    const week = floorTo(at, "week");
    expect(week).toBeLessThanOrEqual(day(2026, 5, 20));
    expect(day(2026, 5, 20) - week).toBeLessThan(7 * 86_400_000);
  });

  it("counts months and days on the account's wall clock", () => {
    expect(addUnits(day(2026, 1, 1), "month", 1)).toBe(day(2026, 2, 1));
    expect(addUnits(day(2026, 11, 1), "quarter", 1)).toBe(day(2027, 2, 1));
    expect(dayEnd(day(2026, 3, 1))).toBe(day(2026, 3, 2) - 1);
    setTimeZone("Europe/Berlin");
    // March in Berlin starts an hour before March in UTC.
    expect(floorTo(day(2026, 3, 10), "month")).toBe(Date.UTC(2026, 1, 28, 23));
    // The day the clocks go forward is 23 hours long.
    const start = floorTo(Date.UTC(2026, 2, 29, 12), "day");
    expect(addUnits(start, "day", 1) - start).toBe(23 * 3_600_000);
  });

  it("reads and writes the days of a date field", () => {
    expect(dayInput(day(2026, 3, 1))).toBe("2026-03-01");
    expect(dayOfInput("2026-03-01")).toEqual({ start: day(2026, 3, 1), end: day(2026, 3, 2) - 1 });
    expect(dayOfInput("1. März")).toBeNull();
    expect(dayOfInput("")).toBeNull();
  });

  it("picks a step for 12 to 60 bars, never more than the admin allows", () => {
    expect(autoUnit(day(2026, 1, 1), day(2026, 1, 31))).toBe("day");
    expect(autoUnit(day(2025, 12, 1), day(2026, 11, 30))).toBe("week");
    expect(autoUnit(day(2020, 1, 1), day(2026, 1, 1))).toBe("quarter");
    expect(unitFor("day", day(2020, 1, 1), day(2026, 1, 1), 400)).toBe("week");
    expect(unitFor("year", day(2020, 1, 1), day(2026, 1, 1), 400)).toBe("year");
    expect(unitFor("auto", day(2026, 1, 1), day(2026, 1, 31), 20)).toBe("week");
  });

  it("lists the starts of the steps between two times", () => {
    expect(binStarts(day(2026, 1, 15), day(2026, 3, 2), "month")).toEqual([
      day(2026, 1, 1),
      day(2026, 2, 1),
      day(2026, 3, 1),
    ]);
    expect(binStarts(day(2026, 1, 1), day(2030, 1, 1), "day", undefined, 3)).toHaveLength(3);
  });
});

describe("steps of the range", () => {
  const march = { from: day(2026, 3, 1), to: day(2026, 4, 1) - 1 };
  const year = { from: day(2026, 1, 1), to: day(2026, 12, 31) };

  it("snaps, shifts and moves an end by whole steps", () => {
    expect(snap({ from: day(2026, 3, 10), to: day(2026, 4, 2) }, "month")).toEqual({
      from: day(2026, 3, 1),
      to: day(2026, 5, 1) - 1,
    });
    expect(shift(march, "month", 1)).toEqual({ from: day(2026, 4, 1), to: day(2026, 5, 1) - 1 });
    expect(moveEnd(march, "month", "to", 2)).toEqual({
      from: day(2026, 3, 1),
      to: day(2026, 6, 1) - 1,
    });
    // The ends never cross.
    expect(moveEnd(march, "month", "to", -3)).toEqual(march);
    expect(moveEnd(march, "month", "from", 4).from).toBe(day(2026, 3, 1));
  });

  it("plays a moving window, a growing range and a single date", () => {
    const window = { kind: "window", speed: 1, end: "stop" } as const;
    const first = firstOf(march, "month", year, "window");
    expect(first).toEqual({ from: day(2026, 1, 1), to: day(2026, 2, 1) - 1 });
    expect(playStep(first, "month", year, window, "range")).toEqual({
      from: day(2026, 2, 1),
      to: day(2026, 3, 1) - 1,
    });
    const grow = { kind: "grow", speed: 1, end: "stop" } as const;
    expect(playStep(first, "month", year, grow, "range")).toEqual({
      from: day(2026, 1, 1),
      to: day(2026, 3, 1) - 1,
    });
    const end = { from: day(2026, 12, 1), to: day(2027, 1, 1) - 1 };
    expect(playStep(end, "month", year, window, "range")).toBeNull();
    expect(playStep(end, "month", year, { ...window, end: "loop" }, "range")).toEqual(
      firstOf(end, "month", year, "window"),
    );
    const date = { from: day(2026, 2, 1) - 1, to: day(2026, 2, 1) - 1 };
    expect(playStep(date, "month", year, window, "date")).toEqual({
      from: day(2026, 3, 1) - 1,
      to: day(2026, 3, 1) - 1,
    });
    expect(playLength(march, "month", year, window)).toBe(12);
  });

  it("says which step of the playback it is (läuft · Schritt N von M)", () => {
    const window = { kind: "window", speed: 1, end: "stop" } as const;
    const first = firstOf(march, "month", year, "window");
    expect(playPosition(first, "month", year, window, "range")).toEqual({ step: 1, of: 12 });
    const third = playStep(
      playStep(first, "month", year, window, "range") ?? first,
      "month",
      year,
      window,
      "range",
    );
    expect(third && playPosition(third, "month", year, window, "range")).toEqual({
      step: 3,
      of: 12,
    });
    // A two-month window has one state less; a growing range counts by its end.
    const two = { from: day(2026, 1, 1), to: day(2026, 3, 1) - 1 };
    expect(playPosition(two, "month", year, window, "range")).toEqual({ step: 1, of: 11 });
    const grow = { kind: "grow", speed: 1, end: "stop" } as const;
    expect(playPosition(two, "month", year, grow, "range")).toEqual({ step: 2, of: 12 });
    // A single date: its day, from the end of the first month.
    const may = { from: day(2026, 6, 1) - 1, to: day(2026, 6, 1) - 1 };
    expect(playPosition(may, "month", year, window, "date")).toEqual({ step: 5, of: 12 });
  });

  it("never steps faster than the admin's shortest step", () => {
    expect(stepMs(1, 250)).toBe(1000);
    expect(stepMs(4, 250)).toBe(250);
    expect(stepMs(4, 400)).toBe(400);
    expect(stepMs(0.5, 250)).toBe(2000);
  });
});

describe("the stored time bar", () => {
  it("reads what it writes and drops what the server would refuse", () => {
    const bar = {
      ...EMPTY_TIME_BAR,
      sources: [PLACED, LIFE, { target: { kind: "node" as const }, property: "x", changed: true }],
      source: 1,
      step: "quarter" as const,
      mode: "difference" as const,
      a: 1,
      b: 2,
      play: { kind: "grow" as const, speed: 4 as const, end: "loop" as const },
      followDashboard: true,
    };
    expect(readTimeBar(writeTimeBar(bar))).toEqual(bar);
    expect(sameTimeBar(bar, readTimeBar(JSON.parse(JSON.stringify(bar))))).toBe(true);
    const odd = readTimeBar({
      sources: [PLACED, PLACED, { property: "x" }, { ...LIFE, changed: true }],
      source: 7,
      step: "decade",
      mode: "later",
      a: "soon",
      play: { speed: 3 },
    });
    expect(odd).toEqual({ ...EMPTY_TIME_BAR, sources: [PLACED] });
    expect(readTimeBar(null)).toBeNull();
  });

  it("keeps its range as a time filter of the filter set", () => {
    const range = { from: day(2026, 3, 1), to: day(2026, 6, 1) - 1 };
    const set = withBarRange(EMPTY_FILTERS, LIFE, range);
    const filter = barFilterOf(set, LIFE);
    expect(filter).toMatchObject({
      target: LIFE.target,
      property: "gueltig_ab",
      keepMissing: true,
      condition: { kind: "time", ...range, until: "gueltig_bis" },
    });
    expect(barRange(set, LIFE)).toEqual(range);
    // Another property's filter is not the bar's.
    expect(barFilterOf(set, PLACED)).toBeUndefined();
    const moved = withBarRange(set, LIFE, { to: day(2026, 4, 1) });
    expect(moved.filters).toHaveLength(1);
    expect(barRange(moved, LIFE)).toEqual({ to: day(2026, 4, 1) });
    expect(withBarRange(moved, LIFE, null).filters).toEqual([]);
  });

  it("finds lifetimes and times of change by their names", () => {
    expect(lifetimePairs(["gueltig_ab", "gueltig_bis", "name"])).toEqual([
      ["gueltig_ab", "gueltig_bis"],
    ]);
    expect(lifetimePairs(["valid_from", "valid_to"])).toEqual([["valid_from", "valid_to"]]);
    expect(lifetimePairs(["start", "price"])).toEqual([]);
    expect(looksChanged("geaendert_am")).toBe(false);
    expect(looksChanged("geändert_am")).toBe(true);
    expect(looksChanged("updated")).toBe(true);
    expect(looksChanged("am")).toBe(false);
  });

  it("starts with a time on edges, then a lifetime", () => {
    const catalog = filterCatalog(model());
    expect(defaultSource(catalog)).toEqual(PLACED);
    expect(suggestedLifetimes(catalog)).toEqual([LIFE]);
    const bar = withDefaultSource(EMPTY_TIME_BAR, catalog);
    expect(activeSource(bar)).toEqual(PLACED);
    // A bar that was set up keeps its own.
    const own = { ...EMPTY_TIME_BAR, sources: [LIFE] };
    expect(withDefaultSource(own, catalog)).toBe(own);
    expect(sourceKey(PLACED)).not.toBe(sourceKey({ ...PLACED, changed: true }));
  });
});

describe("the histogram", () => {
  it("counts points per step and says what is no time", () => {
    const series = timeSeries(model(), PLACED);
    expect(series.inScope).toBe(5);
    expect(series.points).toHaveLength(4);
    expect(series.unreadable).toBe(1);
    expect(series.example).toBe("bald");
    expect(series.min).toBe(day(2026, 1, 15));
    expect(series.max).toBe(day(2026, 8, 1));
    const bins = timeBins(series, series.min as number, series.max as number, "month");
    expect(bins.map((b) => b.count)).toEqual([1, 0, 1, 0, 1, 0, 0, 1]);
  });

  it("counts lifetimes alive per step and an end before the start as unclear", () => {
    const series = timeSeries(model(), LIFE);
    expect(series.inScope).toBe(4);
    expect(series.lives).toHaveLength(2);
    expect(series.unclear).toBe(1);
    const bins = timeBins(series, day(2026, 1, 1), day(2026, 12, 31), "quarter");
    // Abo lives until June, Sensor from July on.
    expect(bins.map((b) => b.count)).toEqual([1, 1, 1, 1]);
  });
});

describe("the range as a filter", () => {
  it("keeps what lives in the range, and what has no time", () => {
    const m = model();
    const set: GraphFilterSet = withBarRange(EMPTY_FILTERS, LIFE, {
      from: day(2026, 8, 1),
      to: day(2026, 8, 31),
    });
    const outcome = evaluateFilters(m, set);
    const named = (id: string) => outcome.nodes[m.index.get(id) as number];
    expect(named("p1")).toBe(0);
    expect(named("p2")).toBe(1);
    // Without a lifetime it stays (keep missing); an unclear one counts as missing.
    expect(named("p3")).toBe(1);
    expect(named("p4")).toBe(1);
    expect(outcome.reports[0]?.unclear).toBe(1);
  });

  it("takes a single date for points as everything up to that day", () => {
    const m = model();
    const set = withBarRange(EMPTY_FILTERS, PLACED, { to: dayEnd(day(2026, 3, 2)) });
    const outcome = evaluateFilters(m, set);
    const edge = (id: string) => outcome.edges[m.edges.findIndex((e) => e.id === id)];
    expect([edge("e1"), edge("e2"), edge("e3"), edge("e4")]).toEqual([1, 1, 0, 0]);
  });
});

describe("times read with a format (Als Zeit lesen)", () => {
  /** Orders whose day stands as German text, as seconds since 1970, or as US text with a time. */
  const ORDERS: GraphSet = {
    nodes: [
      { id: "c", labels: ["Kunde"], properties: { name: "Lea" } },
      { id: "o1", labels: ["Bestellung"], properties: { tag: "15.01.2026", s: 1_768_435_200 } },
      { id: "o2", labels: ["Bestellung"], properties: { tag: "2.3.2026", s: "1772409600" } },
      { id: "o3", labels: ["Bestellung"], properties: { tag: "31.02.2026", s: "bald" } },
      { id: "o4", labels: ["Bestellung"], properties: { tag: "bald", s: 1_780_272_000 } },
    ],
    edges: [
      { id: "b1", type: "BESTELLT", from: "c", to: "o1", properties: { um: "01/15/2026 08:30" } },
      { id: "b2", type: "BESTELLT", from: "c", to: "o2", properties: { um: "03/02/2026 17:05" } },
    ],
    schema: { labels: [], edgeTypes: [], propertyKeys: {} },
  };
  const orders = () => buildGraphModel([ORDERS], { nodeLimit: 100, caption: "name" });
  const TAG: TimeSource = {
    target: { kind: "node", label: "Bestellung" },
    property: "tag",
    format: "DD.MM.YYYY",
  };

  it("checks the grammar the server checks", () => {
    for (const good of [
      "unixSeconds",
      "unixMillis",
      "DD.MM.YYYY",
      "MM/DD/YYYY HH:mm",
      "YYYYMMDD",
    ]) {
      expect(validTimeFormat(good), good).toBe(true);
    }
    for (const bad of [
      "",
      "DD.MM",
      "YYYY-MM-DD-DD",
      "DD.MM.YYYY mm",
      "%d.%m.%Y",
      "yyyy-mm-dd",
      5,
    ]) {
      expect(validTimeFormat(bad), String(bad)).toBe(false);
    }
    expect(validTimeFormat(`DD.MM.YYYY${" ".repeat(30)}`)).toBe(false);
  });

  it("reads text and counts since 1970 on the account's wall clock", () => {
    expect(readTimeAs("15.01.2026", "DD.MM.YYYY")).toBe(day(2026, 1, 15));
    expect(readTimeAs(" 2.3.2026 ", "DD.MM.YYYY")).toBe(day(2026, 3, 2));
    expect(readTimeAs("01/15/2026 08:30", "MM/DD/YYYY HH:mm")).toBe(
      day(2026, 1, 15) + 8.5 * 3_600_000,
    );
    expect(readTimeAs("20260115", "YYYYMMDD")).toBe(day(2026, 1, 15));
    expect(readTimeAs(1_768_435_200, "unixSeconds")).toBe(day(2026, 1, 15));
    expect(readTimeAs("1768435200000", "unixMillis")).toBe(day(2026, 1, 15));
    expect(readTimeAs({ $type: "int64", value: "1768435200" }, "unixSeconds")).toBe(
      day(2026, 1, 15),
    );
    // Days that do not exist, text that does not fit, a number for a pattern.
    expect(readTimeAs("31.02.2026", "DD.MM.YYYY")).toBeNull();
    expect(readTimeAs("15.13.2026", "DD.MM.YYYY")).toBeNull();
    expect(readTimeAs("2026-01-15", "DD.MM.YYYY")).toBeNull();
    expect(readTimeAs(20260115, "YYYYMMDD")).toBeNull();
    expect(readTimeAs("bald", "unixSeconds")).toBeNull();
    // Berlin's wall clock: midnight there is 23:00 UTC the day before.
    setTimeZone("Europe/Berlin");
    expect(readTimeAs("15.01.2026", "DD.MM.YYYY")).toBe(day(2026, 1, 15) - 3_600_000);
  });

  it("counts a source read with a format and filters its range the same way", () => {
    const m = orders();
    const series = timeSeries(m, TAG);
    expect(series.points.sort()).toEqual([day(2026, 1, 15), day(2026, 3, 2)]);
    expect(series.unreadable).toBe(2);
    expect(timeSeries(m, { ...TAG, property: "s", format: "unixSeconds" }).points.length).toBe(3);
    // Without the format nothing of it is a time.
    const { format: _, ...plain } = TAG;
    expect(timeSeries(m, plain).points).toEqual([]);
    const set = withBarRange(EMPTY_FILTERS, TAG, { from: day(2026, 2, 1) });
    expect(barFilterOf(set, TAG)?.condition).toEqual({
      kind: "time",
      from: day(2026, 2, 1),
      format: "DD.MM.YYYY",
    });
    // The same property without the format is another source: its range is not this one.
    expect(barFilterOf(set, plain)).toBeUndefined();
    const outcome = evaluateFilters(m, set);
    const node = (id: string) => outcome.nodes[m.index.get(id) as number];
    expect([node("o1"), node("o2"), node("o3"), node("o4")]).toEqual([0, 1, 1, 1]);
    expect(outcome.reports[0]).toMatchObject({
      inScope: 4,
      withValue: 2,
      matched: 1,
      otherKind: 2,
    });
    // A lifetime and an edge with a time of day read the same way.
    const edge = withBarRange(
      EMPTY_FILTERS,
      { target: { kind: "edge", type: "BESTELLT" }, property: "um", format: "MM/DD/YYYY HH:mm" },
      { to: day(2026, 2, 1) },
    );
    const kept = evaluateFilters(m, edge);
    expect([...kept.edges]).toEqual([1, 0]);
  });

  it("keeps the format where it is stored and drops one the server would refuse", () => {
    const bar = { ...EMPTY_TIME_BAR, sources: [TAG] };
    expect(readTimeBar(writeTimeBar(bar))).toEqual(bar);
    expect(sourceKey(TAG)).not.toBe(sourceKey({ ...TAG, format: "MM/DD/YYYY" }));
    expect(readTimeBar({ sources: [{ ...TAG, format: "%d" }] })?.sources).toEqual([]);
    const stored = {
      mode: "dim",
      filters: [
        {
          id: "t",
          target: TAG.target,
          property: "tag",
          keepMissing: true,
          condition: { kind: "time", from: 1, format: "DD.MM.YYYY" },
        },
        {
          id: "u",
          target: TAG.target,
          property: "tag",
          keepMissing: true,
          condition: { kind: "time", from: 1, format: "DD.MM.YY" },
        },
      ],
    };
    expect(readFilterSet(stored)?.filters.map((f) => f.id)).toEqual(["t"]);
  });
});

describe("the difference", () => {
  it("names what is new, removed and changed between A and B", () => {
    const m = model();
    const sources: TimeSource[] = [
      PLACED,
      LIFE,
      { target: { kind: "node", label: "Kunde" }, property: "geaendert_am", changed: true },
    ];
    const diff = timeDiff(m, sources, day(2026, 3, 1), day(2026, 9, 1));
    const node = (id: string) => diff.nodes[m.index.get(id) as number];
    const edge = (id: string) => diff.edges[m.edges.findIndex((e) => e.id === id)];
    expect(node("p1")).toBe(DIFF.removed);
    expect(node("p2")).toBe(DIFF.added);
    expect(node("p3")).toBe(DIFF.same);
    expect(node("c1")).toBe(DIFF.changed);
    expect(node("c2")).toBe(DIFF.same);
    // Bought before A, its product gone at B.
    expect(edge("e1")).toBe(DIFF.removed);
    expect(edge("e2")).toBe(DIFF.added);
    expect(edge("e4")).toBe(DIFF.added);
    expect(diff.counts.added.nodes).toBe(1);
    expect(diff.counts.removed.edges).toBe(1);
    // A after B reads the other way round.
    expect(timeDiff(m, sources, day(2026, 9, 1), day(2026, 3, 1)).nodes).toEqual(diff.nodes);
  });

  it("counts what was there only in between", () => {
    const m = model();
    const diff = timeDiff(m, [LIFE], day(2026, 7, 15), day(2026, 7, 20));
    expect(diff.nodes[m.index.get("p1") as number]).toBe(DIFF.none);
    const between = timeDiff(m, [LIFE], day(2025, 11, 1), day(2026, 7, 15));
    expect(between.nodes[m.index.get("p1") as number]).toBe(DIFF.between);
    expect(between.counts.between.nodes).toBe(1);
  });
});

describe("the sign of a new or changed edge", () => {
  const node = (x: number, y: number, reach = 6) => ({ x, y, reach });

  it("stands beside the middle of the line, towards the top, clear of the line", () => {
    const flat = edgeSignAt(node(0, 100), node(200, 100));
    expect(flat).toEqual({ x: 100, y: 100 - EDGE_SIGN_OFFSET });
    // Drawn the other way round, the sign stays on the same side.
    expect(edgeSignAt(node(200, 100), node(0, 100))).toEqual(flat);
    const steep = edgeSignAt(node(0, 0), node(0, 200));
    expect(steep?.x).toBeCloseTo(-EDGE_SIGN_OFFSET);
    expect(steep?.y).toBeCloseTo(100);
  });

  it("is left out where the line between the nodes is too short to hold it", () => {
    // 12 px of the line lie inside the two nodes.
    expect(edgeSignAt(node(0, 0), node(EDGE_SIGN_MIN_FREE + 11, 0))).toBeNull();
    expect(edgeSignAt(node(0, 0), node(EDGE_SIGN_MIN_FREE + 12, 0))).not.toBeNull();
    // Large nodes take more of a line.
    expect(edgeSignAt(node(0, 0, 30), node(EDGE_SIGN_MIN_FREE + 12, 0, 30))).toBeNull();
    // Short lines still get their sign: one sign width of free line is enough.
    expect(EDGE_SIGN_MIN_FREE).toBe(EDGE_SIGN_PX);
    expect(edgeSignAt(node(0, 0), node(30, 0))).not.toBeNull();
  });

  it("goes to the other side of the line where a node or a label is in the way", () => {
    // A label box just above the middle of a flat line.
    const label = { minX: 90, maxX: 150, minY: 84, maxY: 96 };
    const room = signRoom([], [label]);
    expect(edgeSignAt(node(0, 100), node(200, 100), room)).toEqual({
      x: 100,
      y: 100 + EDGE_SIGN_OFFSET,
    });
    // A node below as well: the sign moves along the line, out of both.
    const both = signRoom([{ x: 100, y: 112, radius: 6 }], [label]);
    const moved = edgeSignAt(node(0, 100), node(200, 100), both);
    expect(moved?.x).toBeCloseTo(70);
    expect(moved?.y).toBeCloseTo(100 - EDGE_SIGN_OFFSET);
    // Far from both, a sign stands where it would anyway.
    expect(edgeSignAt(node(0, 300), node(200, 300), both)).toEqual({
      x: 100,
      y: 300 - EDGE_SIGN_OFFSET,
    });
  });

  it("finds room beside a short line between small nodes, and is left out only where none is", () => {
    // 30 px between two small nodes: beside the middle is clear of both.
    const small = [
      { x: 0, y: 0, radius: 6 },
      { x: 30, y: 0, radius: 6 },
    ];
    expect(edgeSignAt(node(0, 0), node(30, 0), signRoom(small, []))).toEqual({
      x: 15,
      y: -EDGE_SIGN_OFFSET,
    });
    // A label lying along the whole line: the sign stands above it, twice as far off.
    const along = signRoom(small, [{ minX: 10, maxX: 60, minY: -8, maxY: 8 }]);
    expect(edgeSignAt(node(0, 0), node(30, 0), along)).toEqual({
      x: 15,
      y: -2 * EDGE_SIGN_OFFSET,
    });
    // Covered far around the line: no place is clear.
    const covered = signRoom(small, [{ minX: -40, maxX: 80, minY: -40, maxY: 40 }]);
    expect(edgeSignAt(node(0, 0), node(30, 0), covered)).toBeNull();
  });

  it("checks a point against the node shapes and label boxes nearby", () => {
    const room = signRoom(
      [{ x: 0, y: 0, radius: 10 }],
      [{ minX: 200, maxX: 260, minY: 0, maxY: 12 }],
    );
    expect(room(0, 0)).toBe(false);
    expect(room(14, 0)).toBe(false);
    expect(room(40, 0)).toBe(true);
    expect(room(230, 6)).toBe(false);
    expect(room(196, 6)).toBe(false);
    expect(room(230, 40)).toBe(true);
  });

  it("leaves the middle, where an edge's own label stands, for last when edge labels show", () => {
    const flat = edgeSignAt(node(0, 100), node(200, 100), undefined, true);
    expect(flat?.x).toBeCloseTo(70);
    expect(flat?.y).toBeCloseTo(100 - EDGE_SIGN_OFFSET);
    // Every other place covered: the middle is still tried.
    const ends = signRoom(
      [],
      [
        { minX: 0, maxX: 90, minY: 60, maxY: 140 },
        { minX: 110, maxX: 200, minY: 60, maxY: 140 },
      ],
    );
    expect(edgeSignAt(node(0, 100), node(200, 100), ends, true)).toEqual({
      x: 100,
      y: 100 - EDGE_SIGN_OFFSET,
    });
  });
});

describe("the room the edge signs check against", () => {
  // What the drawing drew, in its own px: one node and its label to the right.
  const frame: LabelFrame = {
    nodes: [{ index: 3, x: 50, y: 40, radius: 6, shape: "circle" }],
    labels: [{ index: 3, box: { minX: 60, maxX: 120, minY: 34, maxY: 46 } }],
  };
  // The stage starts at (300, 200) on the page, the drawing 100 px further right inside it.
  const stage = { left: 300, top: 200 };
  const targetOf = (kind: "node" | "edge", index: number): CanvasTarget | null =>
    kind === "node" && index === 3 ? { kind, index, x: 450, y: 240, reach: 6 } : null;

  it("moves the drawn frame into the stage by the place of one drawn node", () => {
    expect(stageShift(frame, { targetOf }, stage)).toEqual({ x: 100, y: 0 });
    // Without a node placed on the page there is nothing to move by.
    expect(stageShift(frame, { targetOf: () => null }, stage)).toEqual({ x: 0, y: 0 });
    expect(stageShift({ nodes: [], labels: [] }, { targetOf }, stage)).toEqual({ x: 0, y: 0 });
  });

  it("blocks the drawn node and label where the stage shows them, not where the drawing has them", () => {
    const room = frameRoom(frame, { x: 100, y: 0 });
    expect(room(150, 40)).toBe(false);
    expect(room(190, 40)).toBe(false);
    expect(room(90, 40)).toBe(true);
    expect(room(50, 40)).toBe(true);
  });

  it("reads the nodes and labels around the stage from the handle, without edges", () => {
    const margins: number[] = [];
    const handle = {
      drawn: (margin: number) => {
        margins.push(margin);
        return frame;
      },
      targetOf,
    };
    const room = drawnRoom(handle, stage);
    expect(margins).toHaveLength(1);
    // Nodes and labels just off the stage count too: a sign may reach over its edge.
    expect(margins[0]).toBeGreaterThanOrEqual(2 * EDGE_SIGN_OFFSET);
    expect(room(150, 40)).toBe(false);
    expect(room(190, 40)).toBe(false);
    expect(room(90, 40)).toBe(true);
  });

  it("is clear everywhere when the drawing drew nothing or cannot say", () => {
    for (const drawn of [() => null, () => ({ nodes: [], labels: [] })]) {
      const room = drawnRoom({ drawn, targetOf }, stage);
      expect(room(0, 0)).toBe(true);
      expect(room(150, 40)).toBe(true);
    }
  });
});
