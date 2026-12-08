import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../../components/Button";
import { Checkbox } from "../../../components/Checkbox";
import { Input, NativeSelect } from "../../../components/Field";
import { Icon } from "../../../components/Icon";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { matchesShortcut } from "../../../shortcuts/registry";
import { filterName, propertyName, targetName } from "../filters/describe";
import type { CatalogEntry, FilterReport } from "../filters/evaluate";
import { FilterPopup } from "../filters/FilterBar";
import type { GraphLimits } from "../filters/useGraphFilters";
import type { GraphModel } from "../model";
import {
  addUnits,
  dayEnd,
  dayInput,
  dayOfInput,
  floorTo,
  type TimeUnit,
  unitFor,
} from "./calendar";
import type { DiffOutcome } from "./diff";
import {
  activeSource,
  looksChanged,
  MAX_TIME_SOURCES,
  type Playback,
  SPEEDS,
  STEP_CHOICES,
  sourceKey,
  suggestedLifetimes,
  type TimeBarSettings,
  type TimeMode,
  type TimeSource,
  timeEntries,
} from "./model";
import { formatName, ReadAsTime } from "./ReadAsTime";
import { type TimeBin, timeBins, timeSeries } from "./series";
import { firstOf, moveEnd, playPosition, playStep, type Range, shift, snap, stepMs } from "./steps";
import "../../../components/iconButton.css";
import "../graph.css";
import "../filters/filters.css";
import "./timebar.css";
import { type DateLocale, dateTimeFormat } from "../../../lib/regionalFormat";

/** A range of the bar: open where an end is absent. */
export interface BarRange {
  from?: number;
  to?: number;
}

/** A change of the bar's settings, its range, or both: one step of the view's history. */
export interface TimeChange {
  bar?: TimeBarSettings;
  /** The new range; null takes it away (everything). */
  range?: BarRange | null;
}

export interface TimeBarProps {
  model: GraphModel;
  catalog: readonly CatalogEntry[];
  /** The bar's settings, with a source picked from the result while none is set up. */
  bar: TimeBarSettings;
  /** The range in effect: while dragging or playing, the one under way. */
  range: BarRange;
  /** Whether the range is the dashboard's (the handles are fixed then). */
  following: boolean;
  /** Changes the settings or the range; with a step's name it is a step of the view's history. */
  onChange: (change: TimeChange, step?: string) => void;
  /** A range under way (dragging, playing), drawn at once but not yet kept; null ends it. */
  onPreview: (range: BarRange | null) => void;
  /** The bar's filter on the loaded result: how many match, how many have a time. */
  report: FilterReport | null;
  /** The difference between A and B while the bar shows it. */
  diff: DiffOutcome | null;
  onlyChanges: boolean;
  onOnlyChanges: (next: boolean) => void;
  limits: GraphLimits;
  /** The dashboard's (or Explore's) time range, which the bar may follow. */
  dashboardRange: { from: number; to: number } | null;
  playing: boolean;
  onPlaying: (next: boolean) => void;
  /** Says a change in the panel's live region. */
  announce: (text: string) => void;
  /** Changes when the bar should take the focus (T, the toolbar's button). */
  focusSignal: number;
  /** The link to the handbook's page about time, where the page has one. */
  help: ReactNode;
  /**
   * A saved exploration's snapshot as A in place of a date (board Graph084, frame 5: "Unterschied
   * zu…"): `title` names the one compared while it is, `onPick` lets the person choose one,
   * `onEnd` goes back to the dates. Absent where there are no snapshots to choose.
   */
  snapshot?: { title: string | null; onPick: () => void; onEnd: () => void } | undefined;
}

type Open = "source" | "exact" | "play" | "readAs" | null;

/** A playback says where it stands at most this often (frame 4). */
const PLAY_ANNOUNCE_MS = 2000;

/** Places a handle or a mark at a share of the axis, through a custom property of its class. */
function placeAt(share: number) {
  return (element: HTMLElement | null) =>
    element?.style.setProperty("--graph-time-at", `${share * 100}%`);
}

/** How a time and a step are written in the bar: days, months, quarters in the account's zone. */
function useTimeFormat(dateLocale: DateLocale, zone: string | null) {
  return useMemo(() => {
    const z = zone === null ? {} : { timeZone: zone };
    const day = dateTimeFormat(dateLocale, { dateStyle: "medium", ...z });
    const month = dateTimeFormat(dateLocale, { month: "short", year: "numeric", ...z });
    const year = dateTimeFormat(dateLocale, { year: "numeric", ...z });
    return {
      day: (ms: number) => day.format(new Date(ms)),
      /** A step's name: "1 Mar 2026", "Mar 2026", "2026". */
      step: (ms: number, unit: TimeUnit, t: Translate) => {
        if (unit === "month") return month.format(new Date(ms));
        if (unit === "year") return year.format(new Date(ms));
        if (unit === "quarter") {
          const m = Number(
            new Intl.DateTimeFormat("en", { month: "numeric", ...z }).format(new Date(ms)),
          );
          return t("graphCanvas.time.quarter", {
            quarter: Math.floor((m - 1) / 3) + 1,
            year: year.format(new Date(ms)),
          });
        }
        if (unit === "week") return t("graphCanvas.time.week", { day: day.format(new Date(ms)) });
        return day.format(new Date(ms));
      },
    };
  }, [dateLocale, zone]);
}

/** "KAUFT · am", "Produkt · gültig_ab bis gültig_bis", "KAUFT · tag, gelesen als DD.MM.YYYY". */
export function sourceName(t: Translate, source: TimeSource): string {
  const name =
    source.until === undefined
      ? filterName(t, source)
      : t("graphCanvas.time.lifetimeName", {
          target: targetName(t, source.target),
          start: propertyName(t, source.property),
          end: propertyName(t, source.until),
        });
  return source.format === undefined
    ? name
    : t("graphCanvas.time.readName", { name, format: formatName(t, source.format) });
}

/** The bar's single date: the end of the range, also for a lifetime's one-day range. */
function dateOf(range: BarRange): number | undefined {
  return range.to;
}

/** The range for a single date: up to its day for points, the day itself for lifetimes. */
export function dateRange(source: TimeSource | undefined, at: number): BarRange {
  const end = dayEnd(at);
  return source?.until === undefined ? { to: end } : { from: end, to: end };
}

/**
 * The time bar of a graph panel (board Graph084, frames 2 to 7, 25 to 27): under the canvas, as
 * wide as it. A histogram over a time property of nodes or edges, a range to drag, type or step
 * through with the keys, a single date, the difference between two dates, and a playback that
 * moves the range while the layout stays. Everything runs on the loaded result in the browser.
 */
export function TimeBar(props: TimeBarProps) {
  const {
    model,
    catalog,
    bar,
    range,
    following,
    onChange,
    onPreview,
    report,
    diff,
    onlyChanges,
    onOnlyChanges,
    limits,
    dashboardRange,
    playing,
    onPlaying,
    announce,
    focusSignal,
    help,
    snapshot,
  } = props;
  const { dateLocale, t, language, timeZone } = useI18n();
  const number = new Intl.NumberFormat(language);
  const format = useTimeFormat(dateLocale, timeZone);
  const source = activeSource(bar);
  const sourceText =
    bar.mode === "difference" && bar.sources.length > 1
      ? t("graphCanvas.time.sources", { count: number.format(bar.sources.length) })
      : source === undefined
        ? t("graphCanvas.time.noSource")
        : sourceName(t, source);
  const series = useMemo(
    () => (source === undefined ? null : timeSeries(model, source)),
    [model, source],
  );
  const [open, setOpen] = useState<Open>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // The property "Als Zeit lesen…" starts with: the source whose values are no times, if any.
  const [readAsFrom, setReadAsFrom] = useState<TimeSource | undefined>(undefined);
  const [table, setTable] = useState(false);
  // A zoom into the axis (the mouse wheel, + and - on the histogram); null shows all of it.
  const [zoom, setZoom] = useState<Range | null>(null);
  const histogramRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (focusSignal > 0) histogramRef.current?.focus();
  }, [focusSignal]);

  // The axis: the result's earliest to latest time, zoomed where asked.
  const data: Range | null =
    series === null || series.min === null || series.max === null
      ? null
      : { from: series.min, to: series.max };
  const domain = zoom ?? data;
  const unit: TimeUnit =
    domain === null ? "month" : unitFor(bar.step, domain.from, domain.to, limits.maxTimeBins);
  const domainFrom = domain?.from;
  const domainTo = domain?.to;
  const bins = useMemo(
    () =>
      series === null || domainFrom === undefined || domainTo === undefined
        ? []
        : timeBins(series, domainFrom, domainTo, unit, limits.maxTimeBins),
    [series, domainFrom, domainTo, unit, limits.maxTimeBins],
  );
  const lifetime = source?.until !== undefined;
  const single = data !== null && data.from === data.to;

  // The axis grows when the explorer loads later times: said once (frame 7).
  const known = useRef<Range | null>(null);
  const sayGrown = useEffectEvent(() => announce(t("graphCanvas.time.announceGrown")));
  const dataFrom = data?.from;
  const dataTo = data?.to;
  useEffect(() => {
    if (dataFrom === undefined || dataTo === undefined) return;
    const before = known.current;
    known.current = { from: dataFrom, to: dataTo };
    if (before !== null && (dataFrom < before.from || dataTo > before.to)) sayGrown();
  }, [dataFrom, dataTo]);

  // Changes are said once they are made: after a drag, never during one (frame 26).
  const [pendingSay, setPendingSay] = useState(0);
  const say = useEffectEvent(() => announce(stateText()));
  useEffect(() => {
    if (pendingSay > 0) say();
  }, [pendingSay]);

  const thing = (count: number) =>
    t(source?.target.kind === "edge" ? "graphCanvas.time.edges" : "graphCanvas.time.nodes", {
      count: number.format(count),
    });

  function rangeText(r: BarRange): string {
    if (bar.mode === "date") {
      const at = dateOf(r);
      return at === undefined ? t("graphCanvas.time.allTime") : format.day(at);
    }
    if (r.from === undefined && r.to === undefined) return t("graphCanvas.time.allTime");
    return t("graphCanvas.time.rangeText", {
      from: r.from === undefined ? t("graphCanvas.time.start") : format.day(r.from),
      to: r.to === undefined ? t("graphCanvas.time.end") : format.day(r.to),
    });
  }

  /** The count beside the range: "5 von 15 Kanten mit Zeit im Bereich · 10 ohne „am“ bleiben". */
  function countText(): string {
    if (series === null || source === undefined) return "";
    const withTime = series.points.length + series.lives.length;
    // Elements of the source's label or type without a readable time; unclear lifetimes are
    // said on their own.
    const without = Math.max(0, series.inScope - withTime - series.unclear);
    const matched = report === null ? withTime : report.matched;
    const key =
      bar.mode === "date"
        ? lifetime
          ? "graphCanvas.time.countLiving"
          : "graphCanvas.time.countUntil"
        : "graphCanvas.time.countInRange";
    const main = t(key, { count: number.format(matched), total: thing(withTime) });
    return without > 0
      ? `${main} · ${t("graphCanvas.time.countWithout", {
          count: number.format(without),
          property: propertyName(t, source.property),
        })}`
      : main;
  }

  function diffText(): string {
    if (diff === null) return "";
    const c = diff.counts;
    return t("graphCanvas.time.diffCount", {
      added: number.format(c.added.nodes + c.added.edges),
      removed: number.format(c.removed.nodes + c.removed.edges),
      changed: number.format(c.changed.nodes + c.changed.edges),
    });
  }

  /** While playing: "läuft · Schritt 3 von 12". */
  function playingText(): string {
    if (data === null) return t("graphCanvas.time.playingNote");
    const at = playPosition(toRange(range, data), unit, data, bar.play, bar.mode);
    return t("graphCanvas.time.playingStep", {
      step: number.format(at.step),
      of: number.format(at.of),
    });
  }

  function stateText(): string {
    if (bar.mode === "difference") {
      return t("graphCanvas.time.announceDiff", { counts: diffText() });
    }
    return t("graphCanvas.time.announceRange", { range: rangeText(range), count: countText() });
  }

  // ---- changes ----

  /** A range made by a drag or a key, kept as a step of the view's history and said. */
  function commit(next: BarRange | null) {
    onPreview(null);
    onChange({ range: next }, t("graphCanvas.time.step.range"));
    setPendingSay((n) => n + 1);
  }

  function setMode(mode: TimeMode) {
    if (mode === bar.mode) return;
    onPlaying(false);
    if (mode === "difference") {
      const a = bar.a ?? range.from ?? data?.from ?? Date.now();
      const b = bar.b ?? range.to ?? data?.to ?? Date.now();
      // The difference compares two dates; the range steps aside (one filter less).
      onChange({ bar: { ...bar, mode, a, b }, range: null }, t(`graphCanvas.time.step.${mode}`));
    } else if (mode === "date") {
      const at = range.to ?? data?.to;
      onChange(
        { bar: { ...bar, mode }, ...(at === undefined ? {} : { range: dateRange(source, at) }) },
        t(`graphCanvas.time.step.${mode}`),
      );
    } else {
      onChange({ bar: { ...bar, mode } }, t(`graphCanvas.time.step.${mode}`));
    }
    announce(t(`graphCanvas.time.announceMode.${mode}`));
  }

  function pickSource(next: TimeSource) {
    const key = sourceKey(next);
    const at = bar.sources.findIndex((s) => sourceKey(s) === key);
    const sources = at >= 0 ? bar.sources : [...bar.sources, next].slice(-MAX_TIME_SOURCES);
    const index = at >= 0 ? at : sources.length - 1;
    // The old source's range goes with it: the bar has one source of time.
    onChange(
      { bar: { ...bar, sources, source: index }, range: null },
      t("graphCanvas.time.step.source", { name: sourceName(t, next) }),
    );
    setZoom(null);
    close(true);
  }

  function removeSource(index: number) {
    const sources = bar.sources.filter((_, i) => i !== index);
    const current = bar.source === index ? 0 : bar.source > index ? bar.source - 1 : bar.source;
    onChange(
      { bar: { ...bar, sources, source: Math.min(current, Math.max(0, sources.length - 1)) } },
      t("graphCanvas.time.step.removeSource"),
    );
  }

  function toggleChanged(index: number) {
    const sources = bar.sources.map((s, i) =>
      i === index ? { ...s, ...(s.changed === true ? { changed: false } : { changed: true }) } : s,
    );
    onChange({ bar: { ...bar, sources: sources.map(clean) } });
  }

  function close(returnFocus: boolean) {
    const back = anchor;
    setOpen(null);
    setAnchor(null);
    if (returnFocus) back?.focus();
  }

  function toggle(kind: Exclude<Open, null>, element: HTMLElement) {
    if (open === kind) close(false);
    else {
      setOpen(kind);
      setAnchor(element);
    }
  }

  /** "Als Zeit lesen…" (frames 2 and 7), from the source menu, the empty state or a note. */
  function readAs(element: HTMLElement | null, from?: TimeSource) {
    setReadAsFrom(from);
    setOpen("readAs");
    if (element !== null) setAnchor(element);
  }

  // ---- playback ----

  const lastSaid = useRef(0);
  const tick = useEffectEvent(() => {
    if (data === null) return;
    const current = toRange(range, data);
    const next = playStep(current, unit, data, bar.play, bar.mode);
    if (next === null) {
      onPlaying(false);
      announce(t("graphCanvas.time.announceEnd"));
      return;
    }
    onPreview(bar.mode === "date" ? dateRange(source, next.to) : next);
    const now = performance.now();
    if (now - lastSaid.current >= PLAY_ANNOUNCE_MS) {
      lastSaid.current = now;
      announce(rangeText(bar.mode === "date" ? dateRange(source, next.to) : next));
    }
  });
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => tick(), stepMs(bar.play.speed, limits.minPlayStepMs));
    return () => clearInterval(timer);
  }, [playing, bar.play.speed, limits.minPlayStepMs]);

  function play() {
    if (playing) {
      onPlaying(false);
      announce(t("graphCanvas.time.announcePaused"));
      return;
    }
    if (data === null || single) return;
    // A range at the end, or none, starts from the beginning.
    const current = toRange(range, data);
    const atEnd = floorTo(current.to, unit) >= floorTo(data.to, unit);
    const open = range.from === undefined && range.to === undefined;
    if (bar.mode === "date") {
      const start =
        atEnd || range.to === undefined
          ? addUnits(floorTo(data.from, unit), unit, 1) - 1
          : current.to;
      onPreview(dateRange(source, start));
    } else if (atEnd || open) {
      onPreview(
        firstOf(
          open ? { from: data.from, to: addUnits(floorTo(data.from, unit), unit, 3) - 1 } : current,
          unit,
          data,
          bar.play.kind,
        ),
      );
    }
    lastSaid.current = performance.now();
    onPlaying(true);
    announce(
      t("graphCanvas.time.announcePlaying", {
        speed: t(`graphCanvas.time.speed.${speedKey(bar.play.speed)}`),
      }),
    );
  }

  function stepBy(n: number) {
    if (data === null) return;
    onPlaying(false);
    const current = toRange(range, data);
    if (bar.mode === "date") {
      const next = addUnits(floorTo(current.to, unit), unit, n + 1) - 1;
      commit(dateRange(source, next));
      return;
    }
    commit(shift(snap(current, unit), unit, n));
  }

  // ---- keys (board Graph084, frame 3) ----

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // Buttons, fields and the handles keep their own keys.
    if (target.closest("button, input, select, [role='slider'], [role='dialog']") !== null) return;
    if (data === null) return;
    const current = toRange(range, data);
    if (matchesShortcut("graphTime.play", event)) {
      event.preventDefault();
      play();
    } else if (matchesShortcut("graphTime.clear", event)) {
      if (range.from === undefined && range.to === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      onPlaying(false);
      commit(null);
    } else if (bar.mode === "difference" || following) {
      return;
    } else if (matchesShortcut("graphTime.moveTo", event)) {
      event.preventDefault();
      commit(moveEnd(snap(current, unit), unit, "to", event.key === "ArrowLeft" ? -1 : 1));
    } else if (matchesShortcut("graphTime.moveFrom", event)) {
      event.preventDefault();
      commit(moveEnd(snap(current, unit), unit, "from", event.key === "ArrowLeft" ? -1 : 1));
    } else if (matchesShortcut("graphTime.shift", event)) {
      event.preventDefault();
      stepBy(event.key === "ArrowLeft" ? -1 : 1);
    } else if (matchesShortcut("graphTime.ends", event)) {
      event.preventDefault();
      const width = snap(current, unit);
      const start = event.key === "Home";
      const span = width.to - width.from;
      commit(
        start
          ? snap({ from: data.from, to: data.from + span }, unit)
          : snap({ from: data.to - span, to: data.to }, unit),
      );
    } else if (matchesShortcut("graphTime.zoomIn", event)) {
      event.preventDefault();
      zoomBy(1 / 1.5, 0.5);
    } else if (matchesShortcut("graphTime.zoomOut", event)) {
      event.preventDefault();
      zoomBy(1.5, 0.5);
    }
  }

  function zoomBy(factor: number, at: number) {
    if (data === null) return;
    const now = zoom ?? data;
    const span = (now.to - now.from) * factor;
    if (span >= data.to - data.from) {
      setZoom(null);
      return;
    }
    // Never finer than a day.
    const width = Math.max(span, 86_400_000);
    const centre = now.from + (now.to - now.from) * at;
    const from = Math.max(data.from, centre - width * at);
    setZoom({ from, to: Math.min(data.to, from + width) });
  }

  // ---- what the bar shows ----

  const noTime = timeEntries(catalog).length === 0 && bar.sources.length === 0;
  const empty =
    report !== null && report.matched === 0 && (range.from !== undefined || range.to !== undefined);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of controls, not a field set
    <div
      ref={rootRef}
      className="graph-timebar"
      role="group"
      aria-labelledby={titleId}
      data-mode={bar.mode}
      onKeyDown={onKey}
    >
      <h3 id={titleId} className="visually-hidden">
        {t("graphCanvas.time.bar")}
      </h3>
      {noTime ? (
        <p className="graph-timebar__state">
          {t("graphCanvas.time.noTime")} {t("graphCanvas.time.noTimeReadAs")}{" "}
          <Button
            variant="ghost"
            size="small"
            aria-haspopup="dialog"
            aria-expanded={open === "readAs"}
            onClick={(event) => readAs(event.currentTarget)}
          >
            {t("graphCanvas.time.readAs")}
          </Button>{" "}
          {help}
        </p>
      ) : (
        <>
          <div className="graph-timebar__tools">
            <div className="graph-timebar__play">
              <Button
                variant="ghost"
                size="small"
                className="icon-button"
                aria-label={t("graphCanvas.time.back")}
                title={t("graphCanvas.time.back")}
                disabled={data === null || following || bar.mode === "difference"}
                onClick={() => stepBy(-1)}
              >
                <Icon name="chevronsLeft" />
              </Button>
              <Button
                variant="ghost"
                size="small"
                className="icon-button"
                aria-label={playing ? t("graphCanvas.time.pause") : t("graphCanvas.time.play")}
                title={playing ? t("graphCanvas.time.pause") : t("graphCanvas.time.play")}
                aria-pressed={playing}
                disabled={data === null || single || following || bar.mode === "difference"}
                onClick={play}
              >
                <PlayGlyph playing={playing} />
              </Button>
              <Button
                variant="ghost"
                size="small"
                className="icon-button"
                aria-label={t("graphCanvas.time.forward")}
                title={t("graphCanvas.time.forward")}
                disabled={data === null || following || bar.mode === "difference"}
                onClick={() => stepBy(1)}
              >
                <Icon name="chevronsRight" />
              </Button>
              <Button
                variant="ghost"
                size="small"
                className="graph-timebar__speed"
                aria-haspopup="dialog"
                aria-expanded={open === "play"}
                aria-label={t("graphCanvas.time.playbackLabel", {
                  speed: t(`graphCanvas.time.speed.${speedKey(bar.play.speed)}`),
                })}
                onClick={(event) => toggle("play", event.currentTarget)}
              >
                {t(`graphCanvas.time.speed.${speedKey(bar.play.speed)}`)}
              </Button>
            </div>
            <Button
              variant="ghost"
              size="small"
              className="graph-timebar__source"
              aria-haspopup="dialog"
              aria-expanded={open === "source"}
              // The whole name also where a narrow bar cuts it.
              title={`${t("graphCanvas.time.from")} ${sourceText}`}
              onClick={(event) => toggle("source", event.currentTarget)}
            >
              <span className="graph-timebar__source-lead">{t("graphCanvas.time.from")}</span>{" "}
              <span className="graph-timebar__source-name">{sourceText}</span>
              <Icon name="chevronDown" size="small" />
            </Button>
            {/* biome-ignore lint/a11y/useSemanticElements: three toggle buttons, not a field set */}
            <div className="graph__segmented" role="group" aria-label={t("graphCanvas.time.mode")}>
              {(["range", "date", "difference"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="graph__segment"
                  aria-pressed={bar.mode === mode}
                  onClick={() => setMode(mode)}
                >
                  {t(`graphCanvas.time.mode.${mode}`)}
                </button>
              ))}
            </div>
            <Button
              variant="ghost"
              size="small"
              className="graph-timebar__table-toggle"
              aria-pressed={table}
              title={t("graphCanvas.time.asTable")}
              onClick={() => setTable(!table)}
            >
              <Icon name="table" />
              {/* In a narrow panel only the icon shows; the word stays for screen readers. */}
              <span className="graph-timebar__table-word">{t("graphCanvas.time.asTable")}</span>
            </Button>
          </div>
          {data === null ? (
            <p className="graph-timebar__state">
              {t("graphCanvas.time.noValues", {
                property: source === undefined ? "" : sourceName(t, source),
              })}{" "}
              {help}
            </p>
          ) : table ? (
            <BinTable
              bins={bins}
              unit={unit}
              format={format}
              range={range}
              lifetime={lifetime}
              name={source === undefined ? "" : sourceName(t, source)}
            />
          ) : (
            <Histogram
              ref={histogramRef}
              bins={bins}
              unit={unit}
              lifetime={lifetime}
              mode={bar.mode}
              range={range}
              a={bar.a}
              b={bar.b}
              fixed={following}
              format={format}
              name={source === undefined ? "" : sourceName(t, source)}
              onPreview={onPreview}
              onCommit={commit}
              onMarks={(a, b) =>
                onChange({ bar: { ...bar, a, b } }, t("graphCanvas.time.step.marks"))
              }
              onZoom={zoomBy}
              zoomed={zoom !== null}
              onUnzoom={() => setZoom(null)}
              onInteract={() => onPlaying(false)}
            />
          )}
          <div className="graph-timebar__foot">
            {bar.mode === "difference" && snapshot?.title != null ? (
              <span className="graph-timebar__range">
                {t("graphCanvas.time.snapshotA", { title: snapshot.title })}
              </span>
            ) : bar.mode === "difference" ? (
              <Button
                variant="ghost"
                size="small"
                className="graph-timebar__range"
                aria-haspopup="dialog"
                aria-expanded={open === "exact"}
                onClick={(event) => toggle("exact", event.currentTarget)}
              >
                {t("graphCanvas.time.marksText", {
                  a: bar.a === undefined ? "" : format.day(bar.a),
                  b: bar.b === undefined ? "" : format.day(bar.b),
                })}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="small"
                className="graph-timebar__range"
                aria-haspopup="dialog"
                aria-expanded={open === "exact"}
                aria-label={t("graphCanvas.time.exactLabel", { range: rangeText(range) })}
                onClick={(event) => toggle("exact", event.currentTarget)}
              >
                <Icon name="calendar" />
                {rangeText(range)}
              </Button>
            )}
            <span className="graph-timebar__count" aria-live="off">
              {playing ? playingText() : bar.mode === "difference" ? diffText() : countText()}
            </span>
            {bar.mode === "difference" && snapshot !== undefined ? (
              snapshot.title === null ? (
                <Button
                  variant="ghost"
                  size="small"
                  aria-haspopup="dialog"
                  onClick={snapshot.onPick}
                >
                  {t("graphCanvas.time.snapshotPick")}
                </Button>
              ) : (
                <Button variant="ghost" size="small" onClick={snapshot.onEnd}>
                  {t("graphCanvas.time.snapshotEnd")}
                </Button>
              )
            ) : null}
          </div>
          {bar.mode === "difference" && diff !== null ? (
            <DiffSummary diff={diff} onlyChanges={onlyChanges} onOnlyChanges={onOnlyChanges} />
          ) : null}
          {series !== null && series.unreadable > 0 ? (
            <p className="graph-timebar__note">
              {t("graphCanvas.time.unreadable", {
                count: number.format(series.unreadable),
                total: number.format(series.inScope),
                property: propertyName(t, source?.property ?? ""),
                example: series.example ?? "",
              })}{" "}
              {source === undefined || source.until !== undefined ? null : (
                <Button
                  variant="ghost"
                  size="small"
                  aria-haspopup="dialog"
                  aria-expanded={open === "readAs"}
                  onClick={(event) => readAs(event.currentTarget, source)}
                >
                  {t("graphCanvas.time.readAs")}
                </Button>
              )}
            </p>
          ) : null}
          {series !== null && series.unclear > 0 ? (
            <p className="graph-timebar__note">
              {t("graphCanvas.time.unclear", { count: number.format(series.unclear) })}
            </p>
          ) : null}
          {single ? (
            <p className="graph-timebar__note">
              {t("graphCanvas.time.single", { total: thing(series?.points.length ?? 0) })}
            </p>
          ) : null}
          {empty && bar.mode !== "difference" ? (
            <p className="graph-timebar__note graph-timebar__empty" role="status">
              {t("graphCanvas.time.empty", { range: rangeText(range) })}{" "}
              <Button variant="ghost" size="small" onClick={() => commit(null)}>
                {t("graphCanvas.time.clear")}
              </Button>
            </p>
          ) : null}
        </>
      )}
      {open !== null && anchor !== null ? (
        <FilterPopup
          anchor={anchor}
          label={t(`graphCanvas.time.popup.${open}`)}
          version={open}
          onClose={close}
        >
          {open === "source" ? (
            <SourceMenu
              catalog={catalog}
              bar={bar}
              unit={unit}
              onPick={pickSource}
              onStep={(step) =>
                onChange({ bar: { ...bar, step } }, t("graphCanvas.time.step.width"))
              }
              onRemove={removeSource}
              onChanged={toggleChanged}
              onReadAs={() => readAs(null)}
            />
          ) : open === "readAs" ? (
            <ReadAsTime
              catalog={catalog}
              model={model}
              initial={readAsFrom}
              day={format.day}
              onPick={pickSource}
            />
          ) : open === "play" ? (
            <PlayMenu
              play={bar.play}
              unit={unit}
              onPlay={(next) => onChange({ bar: { ...bar, play: next } })}
            />
          ) : (
            <ExactRange
              mode={bar.mode}
              range={range}
              a={bar.a}
              b={bar.b}
              source={source}
              following={following}
              canFollow={dashboardRange !== null}
              onRange={(next) => commit(next)}
              onMarks={(a, b) =>
                onChange({ bar: { ...bar, a, b } }, t("graphCanvas.time.step.marks"))
              }
              onFollow={(follow) =>
                onChange(
                  { bar: { ...bar, followDashboard: follow } },
                  t(follow ? "graphCanvas.time.step.follow" : "graphCanvas.time.step.unfollow"),
                )
              }
            />
          )}
        </FilterPopup>
      ) : null}
    </div>
  );
}

/** A source without `changed: false`, as it is kept. */
function clean(source: TimeSource): TimeSource {
  const { changed, ...rest } = source;
  return changed === true ? { ...rest, changed: true } : rest;
}

/** A range from two ends, either open where absent. */
function bounds(from: number | undefined, to: number | undefined): BarRange {
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/** The range with open ends at the edges of the data. */
function toRange(range: BarRange, data: Range): Range {
  return { from: range.from ?? data.from, to: range.to ?? data.to };
}

function speedKey(speed: number): "half" | "1" | "2" | "4" {
  return speed === 0.5 ? "half" : speed === 2 ? "2" : speed === 4 ? "4" : "1";
}

/** Play and pause, drawn like the icons (the set has no media controls). */
function PlayGlyph({ playing }: { playing: boolean }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      {playing ? <path d="M9 6.5v11M15 6.5v11" /> : <path d="M8.5 6v12l9-6z" />}
    </svg>
  );
}

type TimeFormat = ReturnType<typeof useTimeFormat>;

interface HistogramProps {
  ref: React.Ref<HTMLDivElement>;
  bins: readonly TimeBin[];
  unit: TimeUnit;
  lifetime: boolean;
  mode: TimeMode;
  range: BarRange;
  a: number | undefined;
  b: number | undefined;
  fixed: boolean;
  format: TimeFormat;
  name: string;
  onPreview: (range: BarRange | null) => void;
  onCommit: (range: BarRange | null) => void;
  onMarks: (a: number, b: number) => void;
  onZoom: (factor: number, at: number) => void;
  zoomed: boolean;
  onUnzoom: () => void;
  onInteract: () => void;
}

type Drag =
  | { kind: "from" | "to" | "new"; anchor: number }
  | { kind: "move"; grab: number; from: number; to: number }
  | { kind: "a" | "b" }
  | { kind: "date" };

/**
 * The histogram with its range (frame 2, 3): bars in the range strong, the others pale, the
 * handles neutral bars. A drag on a handle moves an end, on the range moves it, on empty space
 * draws a new one; a double click takes one bar. The canvas follows at once; the range is kept
 * when the pointer lets go.
 */
function Histogram({
  ref,
  bins,
  unit,
  lifetime,
  mode,
  range,
  a,
  b,
  fixed,
  format,
  name,
  onPreview,
  onCommit,
  onMarks,
  onZoom,
  zoomed,
  onUnzoom,
  onInteract,
}: HistogramProps) {
  const { t } = useI18n();
  const areaRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [marks, setMarks] = useState<{ a: number; b: number } | null>(null);
  const n = bins.length;
  const most = Math.max(1, ...bins.map((bin) => bin.count));
  const first = bins[0];
  const last = bins.at(-1);
  if (first === undefined || last === undefined) return null;

  const indexOf = (at: number) => {
    let i = 0;
    while (i < n - 1 && (bins[i + 1] as TimeBin).from <= at) i++;
    return i;
  };
  /** Where a time stands along the axis, from 0 to 1. */
  const place = (at: number) => {
    const i = indexOf(at);
    const bin = bins[i] as TimeBin;
    const within = Math.min(1, Math.max(0, (at - bin.from) / Math.max(1, bin.to - bin.from)));
    return (i + within) / n;
  };
  const fromIndex = range.from === undefined ? 0 : indexOf(range.from);
  const toIndex = range.to === undefined ? n - 1 : indexOf(range.to);
  const inRange = (i: number) => i >= fromIndex && i <= toIndex;
  const showRange = mode === "range" && (range.from !== undefined || range.to !== undefined);
  const at = range.to;
  const shownA = marks?.a ?? a;
  const shownB = marks?.b ?? b;

  /** The bar under a pointer. */
  function binAt(clientX: number): number {
    const box = areaRef.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0) return 0;
    return Math.min(n - 1, Math.max(0, Math.floor(((clientX - box.left) / box.width) * n)));
  }
  function timeAt(clientX: number): number {
    const bin = bins[binAt(clientX)] as TimeBin;
    return bin.from;
  }
  const rangeOf = (i: number, j: number): BarRange => {
    const low = bins[Math.min(i, j)] as TimeBin;
    const high = bins[Math.max(i, j)] as TimeBin;
    return { from: low.from, to: high.to - 1 };
  };

  function start(event: PointerEvent<HTMLElement>, next: Drag) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onInteract();
    areaRef.current?.setPointerCapture?.(event.pointerId);
    setDrag(next);
  }

  function onAreaDown(event: PointerEvent<HTMLDivElement>) {
    if (fixed || event.button !== 0) return;
    const i = binAt(event.clientX);
    if (mode === "difference") return;
    if (mode === "date") {
      start(event, { kind: "date" });
      onPreview({ ...range, to: (bins[i] as TimeBin).to - 1 });
      return;
    }
    if (showRange && i >= fromIndex && i <= toIndex) {
      start(event, { kind: "move", grab: i, from: fromIndex, to: toIndex });
      return;
    }
    start(event, { kind: "new", anchor: i });
    onPreview(rangeOf(i, i));
  }

  function previewFor(d: Drag, i: number): BarRange | null {
    switch (d.kind) {
      case "new":
        return rangeOf(d.anchor, i);
      case "from":
        return rangeOf(Math.min(i, toIndex), toIndex);
      case "to":
        return rangeOf(fromIndex, Math.max(i, fromIndex));
      case "move": {
        const delta = Math.max(-d.from, Math.min(n - 1 - d.to, i - d.grab));
        return rangeOf(d.from + delta, d.to + delta);
      }
      case "date":
        return { to: (bins[i] as TimeBin).to - 1 };
      default:
        return null;
    }
  }

  function onMove(event: PointerEvent<HTMLDivElement>) {
    if (drag === null) return;
    if (drag.kind === "a" || drag.kind === "b") {
      const time = timeAt(event.clientX);
      setMarks({
        a: drag.kind === "a" ? time : (marks?.a ?? a ?? time),
        b: drag.kind === "b" ? time : (marks?.b ?? b ?? time),
      });
      return;
    }
    const next = previewFor(drag, binAt(event.clientX));
    if (next !== null) onPreview(lifetimeDate(next, drag));
  }

  /** A single date of a lifetime is its day both ways (from and to). */
  function lifetimeDate(next: BarRange, d: Drag): BarRange {
    return d.kind === "date" && lifetime && next.to !== undefined
      ? { from: next.to, to: next.to }
      : next;
  }

  function onUp(event: PointerEvent<HTMLDivElement>) {
    if (drag === null) return;
    areaRef.current?.releasePointerCapture?.(event.pointerId);
    const d = drag;
    setDrag(null);
    if (d.kind === "a" || d.kind === "b") {
      if (marks !== null) onMarks(marks.a, marks.b);
      setMarks(null);
      return;
    }
    const next = previewFor(d, binAt(event.clientX));
    onCommit(next === null ? null : lifetimeDate(next, d));
  }

  function onDouble(event: React.MouseEvent<HTMLDivElement>) {
    if (fixed || mode !== "range") return;
    const i = binAt(event.clientX);
    onCommit(rangeOf(i, i));
  }

  function onWheel(event: React.WheelEvent<HTMLDivElement>) {
    if (!event.ctrlKey && !event.altKey && Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
    const box = areaRef.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0) return;
    onZoom(event.deltaY > 0 ? 1.25 : 0.8, (event.clientX - box.left) / box.width);
  }

  /** A handle as a slider: the arrows move its end by one bar. */
  function handleKey(end: "from" | "to" | "a" | "b", event: KeyboardEvent<HTMLDivElement>) {
    if (fixed || first === undefined || last === undefined) return;
    const step = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 1;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    onInteract();
    if (end === "a" || end === "b") {
      const now = end === "a" ? a : b;
      if (now === undefined) return;
      const moved = addUnits(floorTo(now, unit), unit, step);
      onMarks(end === "a" ? moved : (a ?? moved), end === "b" ? moved : (b ?? moved));
      return;
    }
    if (mode === "date") {
      const now = at ?? last.to - 1;
      const next = addUnits(floorTo(now, unit), unit, step + 1) - 1;
      onCommit(lifetime ? { from: next, to: next } : { to: next });
      return;
    }
    const current = { from: range.from ?? first.from, to: range.to ?? last.to - 1 };
    onCommit(moveEnd(snap(current, unit), unit, end, step));
  }

  const handle = (end: "from" | "to", where: number, value: number) => (
    <div
      role="slider"
      tabIndex={fixed ? -1 : 0}
      className="graph-timebar__handle"
      ref={placeAt(where)}
      aria-label={t(end === "from" ? "graphCanvas.time.fromHandle" : "graphCanvas.time.toHandle")}
      aria-valuemin={first.from}
      aria-valuemax={last.to}
      aria-valuenow={value}
      aria-valuetext={format.day(value)}
      aria-disabled={fixed || undefined}
      onPointerDown={(event) => (fixed ? undefined : start(event, { kind: end, anchor: 0 }))}
      onKeyDown={(event) => handleKey(end, event)}
    />
  );

  const marker = (which: "a" | "b", value: number | undefined) =>
    value === undefined ? null : (
      <div
        role="slider"
        tabIndex={0}
        className="graph-timebar__mark"
        ref={placeAt(place(value))}
        data-side={place(value) > 0.5 ? "before" : undefined}
        aria-label={t(which === "a" ? "graphCanvas.time.markA" : "graphCanvas.time.markB")}
        aria-valuemin={first.from}
        aria-valuemax={last.to}
        aria-valuenow={value}
        aria-valuetext={format.day(value)}
        onPointerDown={(event) => start(event, { kind: which })}
        onKeyDown={(event) => handleKey(which, event)}
      >
        <span className="graph-timebar__mark-name" aria-hidden="true">
          {which.toUpperCase()}
        </span>
      </div>
    );

  return (
    <div
      className="graph-timebar__histogram"
      ref={(element) => element?.style.setProperty("--bins", String(n))}
    >
      <div
        ref={(element) => {
          areaRef.current = element;
          if (typeof ref === "function") ref(element);
          else if (ref !== null && ref !== undefined) ref.current = element;
        }}
        className="graph-timebar__area"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the histogram takes the bar's keys and pointer
        tabIndex={0}
        role="application"
        aria-label={t("graphCanvas.time.histogram", { name })}
        data-dragging={drag === null ? undefined : ""}
        onPointerDown={onAreaDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={onDouble}
        onWheel={onWheel}
      >
        <svg
          className="graph-timebar__bars"
          viewBox={`0 0 ${n} 100`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {showRange ? (
            <rect
              className="graph-timebar__band"
              x={fromIndex}
              y={0}
              width={toIndex - fromIndex + 1}
              height={100}
            />
          ) : null}
          {lifetime ? (
            <polyline
              className="graph-timebar__line"
              vectorEffect="non-scaling-stroke"
              points={bins
                .map((bin, i) => `${i + 0.5},${100 - Math.max((bin.count / most) * 96, 2)}`)
                .join(" ")}
            />
          ) : (
            bins.map((bin, i) => {
              const height = Math.max((bin.count / most) * 96, 2);
              return (
                <rect
                  key={bin.from}
                  className="graph-timebar__bar"
                  data-in={!showRange || inRange(i) ? "" : undefined}
                  x={i + 0.12}
                  y={100 - height}
                  width={0.76}
                  height={height}
                >
                  <title>{`${format.step(bin.from, unit, t)}: ${bin.count}`}</title>
                </rect>
              );
            })
          )}
        </svg>
        {showRange ? (
          <>
            {handle("from", fromIndex / n, range.from ?? first.from)}
            {handle("to", (toIndex + 1) / n, range.to ?? last.to - 1)}
          </>
        ) : null}
        {mode === "date" && at !== undefined ? (
          <div
            role="slider"
            tabIndex={fixed ? -1 : 0}
            className="graph-timebar__date"
            ref={placeAt(place(at))}
            aria-label={t("graphCanvas.time.dateHandle")}
            aria-valuemin={first.from}
            aria-valuemax={last.to}
            aria-valuenow={at}
            aria-valuetext={format.day(at)}
            onPointerDown={(event) => (fixed ? undefined : start(event, { kind: "date" }))}
            onKeyDown={(event) => handleKey("to", event)}
          />
        ) : null}
        {mode === "difference" ? (
          <>
            {marker("a", shownA)}
            {marker("b", shownB)}
          </>
        ) : null}
      </div>
      <div className="graph-timebar__axis" aria-hidden="true">
        <span>{format.step(first.from, unit, t)}</span>
        <span className="graph-timebar__axis-unit">
          {t("graphCanvas.time.unitNote", { unit: t(`graphCanvas.time.unit.${unit}`) })}
          {zoomed ? (
            <Button variant="ghost" size="small" onClick={onUnzoom} tabIndex={-1}>
              {t("graphCanvas.time.unzoom")}
            </Button>
          ) : null}
        </span>
        <span>{format.step(last.from, unit, t)}</span>
      </div>
      {zoomed ? (
        <Button variant="ghost" size="small" className="visually-hidden" onClick={onUnzoom}>
          {t("graphCanvas.time.unzoom")}
        </Button>
      ) : null}
    </div>
  );
}

/** The histogram as a table (frame 26): a row per bar with its count. */
function BinTable({
  bins,
  unit,
  format,
  range,
  lifetime,
  name,
}: {
  bins: readonly TimeBin[];
  unit: TimeUnit;
  format: TimeFormat;
  range: BarRange;
  lifetime: boolean;
  name: string;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const inRange = (bin: TimeBin) =>
    (range.from === undefined || bin.to > range.from) &&
    (range.to === undefined || bin.from <= range.to);
  return (
    <div className="graph-timebar__table-wrap">
      <table className="graph-filterbar__table">
        <caption className="visually-hidden">{t("graphCanvas.time.histogram", { name })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("graphCanvas.time.tableStep")}</th>
            <th scope="col">
              {t(lifetime ? "graphCanvas.time.tableLiving" : "graphCanvas.time.tableCount")}
            </th>
          </tr>
        </thead>
        <tbody>
          {bins.map((bin) => (
            <tr key={bin.from} data-in={inRange(bin) ? "" : undefined}>
              <td>{format.step(bin.from, unit, t)}</td>
              <td>{number.format(bin.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The legend of the difference (frame 6): new, removed, changed, with "only the changes". */
function DiffSummary({
  diff,
  onlyChanges,
  onOnlyChanges,
}: {
  diff: DiffOutcome;
  onlyChanges: boolean;
  onOnlyChanges: (next: boolean) => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const c = diff.counts;
  const both = (counts: { nodes: number; edges: number }) =>
    t("graphCanvas.time.diff.both", {
      nodes: number.format(counts.nodes),
      edges: number.format(counts.edges),
    });
  return (
    <div className="graph-timebar__diff">
      {/* biome-ignore lint/a11y/useSemanticElements: two toggle buttons, not a field set */}
      <div className="graph__segmented" role="group" aria-label={t("graphCanvas.time.diff.show")}>
        {([false, true] as const).map((only) => (
          <button
            key={String(only)}
            type="button"
            className="graph__segment"
            aria-pressed={onlyChanges === only}
            onClick={() => onOnlyChanges(only)}
          >
            {t(only ? "graphCanvas.time.diff.onlyChanges" : "graphCanvas.time.diff.all")}
          </button>
        ))}
      </div>
      <ul className="graph-timebar__diff-list">
        <li>
          <span className="graph-timebar__sign" aria-hidden="true">
            +
          </span>
          <span className="graph-timebar__diff-name">{t("graphCanvas.time.diff.added")}</span>{" "}
          {both(c.added)}
        </li>
        <li>
          <span className="graph-timebar__sign" data-kind="removed" aria-hidden="true">
            {"−"}
          </span>
          <span className="graph-timebar__diff-name">{t("graphCanvas.time.diff.removed")}</span>{" "}
          {both(c.removed)}
        </li>
        <li>
          <span className="graph-timebar__sign" aria-hidden="true">
            {"≠"}
          </span>
          <span className="graph-timebar__diff-name">{t("graphCanvas.time.diff.changed")}</span>{" "}
          {both(c.changed)}
        </li>
      </ul>
      {c.between.nodes + c.between.edges > 0 ? (
        <p className="graph-timebar__note">
          {t("graphCanvas.time.diff.between", {
            count: both(c.between),
          })}
        </p>
      ) : null}
    </div>
  );
}

/** "Zeit aus" (frame 2): the time properties of the result, lifetimes, and the step. */
function SourceMenu({
  catalog,
  bar,
  unit,
  onPick,
  onStep,
  onRemove,
  onChanged,
  onReadAs,
}: {
  catalog: readonly CatalogEntry[];
  bar: TimeBarSettings;
  unit: TimeUnit;
  onPick: (source: TimeSource) => void;
  onStep: (step: TimeBarSettings["step"]) => void;
  onRemove: (index: number) => void;
  onChanged: (index: number) => void;
  /** "Als Zeit lesen…": a number or text read as a time with a format. */
  onReadAs: () => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const entries = timeEntries(catalog);
  const active = activeSource(bar);
  const activeKey = active === undefined ? "" : sourceKey(active);
  const lives = suggestedLifetimes(catalog);
  const [own, setOwn] = useState<{ target: string; start: string; end: string } | null>(null);
  const targets = [...new Set(entries.map((e) => e.key.slice(0, e.key.lastIndexOf("|"))))];
  const entry = (e: CatalogEntry) => {
    const source: TimeSource = {
      target: e.target,
      property: e.property,
      ...(looksChanged(e.property) ? { changed: true } : {}),
    };
    const pressed = sourceKey(source) === activeKey;
    return (
      <button
        key={e.key}
        type="button"
        data-entry=""
        className="graph-filterbar__entry"
        aria-pressed={pressed}
        onClick={() => onPick(source)}
      >
        <span className="graph-filterbar__entry-name">{filterName(t, e)}</span>
        <span className="graph-filterbar__entry-kind">
          {t("graphCanvas.time.entryCount", {
            count: number.format(e.withValue),
            total: number.format(e.inScope),
          })}
        </span>
      </button>
    );
  };
  const ownTargetEntries =
    own === null ? [] : entries.filter((e) => e.key.startsWith(`${own.target}|`));
  return (
    <div className="graph-filterbar__add-list graph-timebar__menu">
      <div className="graph-filterbar__groups graph-timebar__groups">
        {(["edge", "node"] as const).map((kind) => {
          const list = entries.filter((e) => e.target.kind === kind);
          return list.length === 0 ? null : (
            <section
              key={kind}
              className="graph-filterbar__group"
              aria-label={t(`graphCanvas.time.group.${kind}`)}
            >
              <h3 className="graph-filterbar__group-title">
                {t(`graphCanvas.time.group.${kind}`)}
              </h3>
              {list.map(entry)}
            </section>
          );
        })}
        <section className="graph-filterbar__group" aria-label={t("graphCanvas.time.group.life")}>
          <h3 className="graph-filterbar__group-title">{t("graphCanvas.time.group.life")}</h3>
          {lives.map((life) => (
            <button
              key={sourceKey(life)}
              type="button"
              data-entry=""
              className="graph-filterbar__entry"
              aria-pressed={sourceKey(life) === activeKey}
              onClick={() => onPick(life)}
            >
              <span className="graph-filterbar__entry-name">{sourceName(t, life)}</span>
            </button>
          ))}
          {own === null ? (
            <button
              type="button"
              data-entry=""
              className="graph-filterbar__entry"
              disabled={targets.length === 0}
              onClick={() => {
                const first = targets[0];
                if (first !== undefined) setOwn({ target: first, start: "", end: "" });
              }}
            >
              <span className="graph-filterbar__entry-name">{t("graphCanvas.time.ownLife")}</span>
              <span className="graph-filterbar__entry-kind">
                {t("graphCanvas.time.ownLifeHint")}
              </span>
            </button>
          ) : (
            <OwnLifetime
              targets={targets}
              entries={entries}
              value={own}
              options={ownTargetEntries}
              onChange={setOwn}
              onPick={onPick}
            />
          )}
        </section>
        <section className="graph-filterbar__group" aria-label={t("graphCanvas.time.group.readAs")}>
          <h3 className="graph-filterbar__group-title">{t("graphCanvas.time.group.readAs")}</h3>
          <button type="button" data-entry="" className="graph-filterbar__entry" onClick={onReadAs}>
            <span className="graph-filterbar__entry-name">{t("graphCanvas.time.readAs")}</span>
            <span className="graph-filterbar__entry-kind">{t("graphCanvas.time.readAsHint")}</span>
          </button>
        </section>
        {bar.sources.length > 1 ? (
          <section
            className="graph-filterbar__group"
            aria-label={t("graphCanvas.time.group.setUp")}
          >
            <h3 className="graph-filterbar__group-title">{t("graphCanvas.time.group.setUp")}</h3>
            <p className="graph-filterbar__note">{t("graphCanvas.time.setUpNote")}</p>
            <ul className="graph-timebar__setup">
              {bar.sources.map((source, index) => (
                <li key={sourceKey(source)}>
                  <span className="graph-timebar__setup-name">{sourceName(t, source)}</span>
                  {source.until === undefined ? (
                    <Checkbox
                      label={t("graphCanvas.time.asChange")}
                      className="graph-timebar__setup-changed"
                      checked={source.changed === true}
                      onChange={() => onChanged(index)}
                    />
                  ) : null}
                  <Button
                    variant="ghost"
                    size="small"
                    className="icon-button"
                    aria-label={t("graphCanvas.time.removeSource", { name: sourceName(t, source) })}
                    title={t("graphCanvas.time.removeSource", { name: sourceName(t, source) })}
                    disabled={index === bar.source}
                    onClick={() => onRemove(index)}
                  >
                    <Icon name="close" />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <section className="graph-filterbar__group" aria-label={t("graphCanvas.time.group.step")}>
          <h3 className="graph-filterbar__group-title">{t("graphCanvas.time.group.step")}</h3>
          {STEP_CHOICES.map((step) => (
            <button
              key={step}
              type="button"
              data-entry=""
              className="graph-filterbar__entry"
              aria-pressed={bar.step === step}
              onClick={() => onStep(step)}
            >
              <span className="graph-filterbar__entry-name">
                {step === "auto"
                  ? t("graphCanvas.time.unitAuto", { unit: t(`graphCanvas.time.unit.${unit}`) })
                  : t(`graphCanvas.time.unit.${step}`)}
              </span>
            </button>
          ))}
          <p className="graph-filterbar__note">{t("graphCanvas.time.stepNote")}</p>
        </section>
      </div>
      <p className="graph-filterbar__note">{t("graphCanvas.time.sourceNote")}</p>
    </div>
  );
}

/** "Eigene Lebensdauer…": a label or type and the two properties where it begins and ends. */
function OwnLifetime({
  targets,
  entries,
  value,
  options,
  onChange,
  onPick,
}: {
  targets: readonly string[];
  entries: readonly CatalogEntry[];
  value: { target: string; start: string; end: string };
  options: readonly CatalogEntry[];
  onChange: (next: { target: string; start: string; end: string }) => void;
  onPick: (source: TimeSource) => void;
}) {
  const { t } = useI18n();
  const targetId = useId();
  const startId = useId();
  const endId = useId();
  const of = (key: string) => entries.find((e) => e.key.startsWith(`${key}|`));
  const target = of(value.target)?.target;
  const ready =
    target !== undefined && value.start !== "" && value.end !== "" && value.start !== value.end;
  return (
    <div className="graph-timebar__own">
      <label htmlFor={targetId}>{t("graphCanvas.time.ownTarget")}</label>
      <NativeSelect
        id={targetId}
        value={value.target}
        onChange={(event) => onChange({ target: event.target.value, start: "", end: "" })}
      >
        {targets.map((key) => {
          const found = of(key);
          return found === undefined ? null : (
            <option key={key} value={key}>
              {targetName(t, found.target)}
            </option>
          );
        })}
      </NativeSelect>
      <label htmlFor={startId}>{t("graphCanvas.time.ownStart")}</label>
      <NativeSelect
        id={startId}
        value={value.start}
        onChange={(event) => onChange({ ...value, start: event.target.value })}
      >
        <option value="">{t("graphCanvas.time.ownPick")}</option>
        {options.map((e) => (
          <option key={e.property} value={e.property}>
            {e.property}
          </option>
        ))}
      </NativeSelect>
      <label htmlFor={endId}>{t("graphCanvas.time.ownEnd")}</label>
      <NativeSelect
        id={endId}
        value={value.end}
        onChange={(event) => onChange({ ...value, end: event.target.value })}
      >
        <option value="">{t("graphCanvas.time.ownPick")}</option>
        {options.map((e) => (
          <option key={e.property} value={e.property}>
            {e.property}
          </option>
        ))}
      </NativeSelect>
      <Button
        variant="secondary"
        size="small"
        disabled={!ready}
        onClick={() => {
          if (ready) onPick({ target, property: value.start, until: value.end });
        }}
      >
        {t("graphCanvas.time.ownApply")}
      </Button>
    </div>
  );
}

/** The playback's settings (frame 4): window or growing, speed, and what happens at the end. */
function PlayMenu({
  play,
  unit,
  onPlay,
}: {
  play: Playback;
  unit: TimeUnit;
  onPlay: (next: Playback) => void;
}) {
  const { t } = useI18n();
  const row = <K extends keyof Playback>(
    key: K,
    label: string,
    values: readonly Playback[K][],
    word: (value: Playback[K]) => string,
  ) => (
    <div className="graph-timebar__play-row">
      <span className="graph-timebar__play-label">{label}</span>
      {/* biome-ignore lint/a11y/useSemanticElements: toggle buttons, not a field set */}
      <div className="graph__segmented" role="group" aria-label={label}>
        {values.map((value) => (
          <button
            key={String(value)}
            type="button"
            className="graph__segment"
            aria-pressed={play[key] === value}
            onClick={() => onPlay({ ...play, [key]: value })}
          >
            {word(value)}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <div className="graph-filterbar__card graph-timebar__play-menu">
      {row("kind", t("graphCanvas.time.playKind"), ["window", "grow"] as const, (v) =>
        t(`graphCanvas.time.playKind.${v}`),
      )}
      <div className="graph-timebar__play-row">
        <span className="graph-timebar__play-label">{t("graphCanvas.time.playStep")}</span>
        <span>
          {t("graphCanvas.time.playStepValue", { unit: t(`graphCanvas.time.unit.${unit}`) })}
        </span>
      </div>
      {row("speed", t("graphCanvas.time.playSpeed"), SPEEDS, (v) =>
        t(`graphCanvas.time.speed.${speedKey(v)}`),
      )}
      {row("end", t("graphCanvas.time.playEnd"), ["stop", "loop"] as const, (v) =>
        t(`graphCanvas.time.playEnd.${v}`),
      )}
      <p className="graph-filterbar__note">{t("graphCanvas.time.playNote")}</p>
    </div>
  );
}

/** "Genau eingeben" (frame 3): the days typed, quick ranges, and following the dashboard. */
function ExactRange({
  mode,
  range,
  a,
  b,
  source,
  following,
  canFollow,
  onRange,
  onMarks,
  onFollow,
}: {
  mode: TimeMode;
  range: BarRange;
  a: number | undefined;
  b: number | undefined;
  source: TimeSource | undefined;
  following: boolean;
  canFollow: boolean;
  onRange: (range: BarRange | null) => void;
  onMarks: (a: number, b: number) => void;
  onFollow: (follow: boolean) => void;
}) {
  const { t } = useI18n();
  const fromId = useId();
  const toId = useId();
  const followId = useId();
  const followHint = useId();
  const field = (
    id: string,
    label: string,
    value: number | undefined,
    set: (day: { start: number; end: number } | null) => void,
    disabled = false,
  ) => (
    <span className="graph-filterbar__end-field">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="date"
        className="graph-filterbar__end-input"
        value={value === undefined ? "" : dayInput(value)}
        disabled={disabled}
        data-autofocus={label === "" ? undefined : ""}
        onChange={(event) => set(event.target.value === "" ? null : dayOfInput(event.target.value))}
      />
    </span>
  );
  if (mode === "difference") {
    return (
      <div className="graph-filterbar__card">
        <div className="graph-timebar__exact">
          {field(fromId, t("graphCanvas.time.markA"), a, (day) => {
            if (day !== null) onMarks(day.start, b ?? day.start);
          })}
          {field(toId, t("graphCanvas.time.markB"), b, (day) => {
            if (day !== null) onMarks(a ?? day.start, day.start);
          })}
        </div>
        <p className="graph-filterbar__note">{t("graphCanvas.time.diffNote")}</p>
      </div>
    );
  }
  const now = Date.now();
  const quick: { key: "all" | "last30" | "last90" | "thisYear"; range: BarRange | null }[] = [
    { key: "all", range: null },
    { key: "last30", range: { from: dayEnd(now - 30 * 86_400_000) + 1, to: dayEnd(now) } },
    { key: "last90", range: { from: dayEnd(now - 90 * 86_400_000) + 1, to: dayEnd(now) } },
    { key: "thisYear", range: { from: floorTo(now, "year"), to: dayEnd(now) } },
  ];
  return (
    <div className="graph-filterbar__card">
      {mode === "date" ? (
        <div className="graph-timebar__exact">
          {field(
            toId,
            t("graphCanvas.time.dateField"),
            range.to,
            (day) => onRange(day === null ? null : dateRange(source, day.start)),
            following,
          )}
        </div>
      ) : (
        <div className="graph-timebar__exact">
          {field(
            fromId,
            t("graphCanvas.filter.from"),
            range.from,
            (day) => onRange(bounds(day?.start, range.to)),
            following,
          )}
          {field(
            toId,
            t("graphCanvas.filter.to"),
            range.to,
            (day) => onRange(bounds(range.from, day?.end)),
            following,
          )}
        </div>
      )}
      {mode === "range" ? (
        <p className="graph-filterbar__value-tools">
          {quick.map((q) => (
            <Button
              key={q.key}
              variant="ghost"
              size="small"
              disabled={following}
              onClick={() => onRange(q.range)}
            >
              {t(`graphCanvas.time.quick.${q.key}`)}
            </Button>
          ))}
        </p>
      ) : null}
      {canFollow ? (
        <p className="graph-filterbar__keep">
          <Checkbox
            id={followId}
            checked={following}
            aria-describedby={followHint}
            onChange={(event) => onFollow(event.target.checked)}
          />
          <label htmlFor={followId}>{t("graphCanvas.time.follow")}</label>
        </p>
      ) : null}
      {canFollow ? (
        <p className="graph-filterbar__note" id={followHint}>
          {t("graphCanvas.time.followNote")}
        </p>
      ) : null}
    </div>
  );
}
