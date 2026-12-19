import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { isRecord } from "../../api/client";
import type { Field, Frame } from "../../api/generated/shapes";
import { useI18n } from "../../i18n/i18n";
import type { DateLocale } from "../../lib/regionalFormat";
import { fitAxisLabels, MAX_AXIS_SHARE } from "../axis";
import { categoryLabels, clampLabel, LABEL_LINE, TURNED_OFFSET } from "../categoryAxis";
import { FreeColorGroup } from "../fieldConfig/FreeColor";
import {
  displayNameOf,
  displayText,
  displayValue,
  EMPTY_FIELD_CONFIG,
  type FieldConfig,
  type FieldOptions,
  fieldOptionsFor,
} from "../fieldConfig/fieldConfig";
import { STACKINGS, type Stacking } from "../fieldConfig/graphStyle";
import { Legend, WithLegend } from "../fieldConfig/Legend";
import { LegendTooltipEditor } from "../fieldConfig/LegendTooltipEditor";
import {
  type LegendOptions,
  legendTexts,
  parseLegend,
  parseTooltip,
  type TooltipOptions,
} from "../fieldConfig/legendOptions";
import {
  type ColorLook,
  colorsByThresholds,
  seriesColor,
  stepColor,
  valueColor,
} from "../fieldConfig/seriesColor";
import { legacyUnit } from "../fieldConfig/upgrade";
import {
  distinctSeriesNames,
  formatValue,
  frameName,
  rowCount,
  toNumber,
  valueFields,
} from "../frame";
import { rowPairs, selectionValues } from "../interplay/model";
import { useInterplay } from "../interplay/useInterplay";
import { labelWidth, shortenText, useProbeFont } from "../measure";
import { BarPreview } from "../picker/previews";
import { Readout, type ReadoutItem } from "../readout";
import { CheckboxField, EmptyPanel, emptyReason, SelectField } from "../shared";
import type { PanelEditorProps, PanelPlugin, PanelProps } from "../types";
import { useElementSize } from "../useElementSize";
import { AXIS_GAP, axisRoom, barAxis, ValueAxisMarks } from "../valueAxis";
import "../viz.css";

const NO_BARS: ReadonlySet<number> = new Set();

/** Category names under the bars: as many as fit without touching, or none. */
export const CATEGORY_LABELS = ["auto", "hidden"] as const;

export interface BarOptions {
  /** Each bar's value above it, where the bar is wide enough for the text. */
  showValues: boolean;
  categoryLabels: (typeof CATEGORY_LABELS)[number];
  /** The series of a category side by side (off), on each other, or on each other to 100 %. */
  stacking: Stacking;
  legend: LegendOptions;
  tooltip: TooltipOptions;
  /** A unit typed before the field options existed; the field options' unit wins. */
  unit?: string;
}

function parseOptions(stored: unknown): BarOptions {
  const value = isRecord(stored) ? stored : {};
  const options: BarOptions = {
    showValues: value.showValues === true,
    categoryLabels: CATEGORY_LABELS.find((c) => c === value.categoryLabels) ?? "auto",
    stacking: STACKINGS.find((s) => s === value.stacking) ?? "none",
    legend: parseLegend(value),
    tooltip: parseTooltip(value),
  };
  if (typeof value.unit === "string" && value.unit !== "") {
    options.unit = value.unit;
  }
  return options;
}

/** More bars than this would be thinner than a pixel or two; the rest is left out with a note. */
const MAX_BARS = 500;
const PAD = 8;
/** Room above a bar (or below a negative one) for its value. */
const VALUE_ROOM = 14;
/** From a bar's end to the middle of its value's line, in px. */
const VALUE_OFFSET = 6;
/** Share of the chart's height the values at the bars' ends may take, turned ones included. */
const MAX_VALUE_SHARE = 0.3;
/** Room kept around a value written inside a bar, in px. */
const INSIDE_ROOM = 4;
/** Share of a category's width its bars take; the rest separates the categories. */
const GROUP_FILL = 0.8;
/** The gap between bars of one category, in px, where the bars are wide enough for it. */
const BAR_GAP = 2;

/**
 * Where the bars of one category go: the group takes most of the category's width, centered,
 * and its bars share it, with a small gap between them once they are wide enough.
 */
export function barSlots(
  group: number,
  series: number,
): { offset: number; width: number; step: number } {
  const span = group * GROUP_FILL;
  const step = span / Math.max(series, 1);
  const gap = series > 1 && step >= BAR_GAP * 4 ? BAR_GAP : 0;
  return { offset: (group - span) / 2, width: Math.max(step - gap, 1), step };
}

/** One bar or one part of a stacked bar, from one value to another on the value axis. */
export interface BarSegment {
  from: number;
  to: number;
}

/**
 * Where each value's bar runs, per series and category. Side by side (`none`) every bar stands
 * on `base`; stacked, positive values pile up from zero and negative ones down from it, in the
 * series' order; `percent` stacks each value's share of its category's total (of the absolute
 * values) to 100. Missing values, and values a log axis cannot draw (≤ 0), have no bar.
 */
export function barSegments(
  series: readonly (readonly (number | null)[])[],
  categories: number,
  stacking: Stacking,
  base: number,
  log: boolean,
): (BarSegment | null)[][] {
  const out = series.map((): (BarSegment | null)[] => []);
  const drawn = (v: number | null | undefined): v is number =>
    v !== null && v !== undefined && !(log && v <= 0);
  for (let row = 0; row < categories; row++) {
    let total = 0;
    if (stacking === "percent") {
      for (const values of series) {
        const v = values[row];
        if (drawn(v)) total += Math.abs(v);
      }
    }
    let up = 0;
    let down = 0;
    series.forEach((values, index) => {
      const v = values[row];
      const segments = out[index] as (BarSegment | null)[];
      if (!drawn(v)) {
        segments.push(null);
        return;
      }
      if (stacking === "none") {
        segments.push({ from: base, to: v });
        return;
      }
      const part = stacking === "percent" ? (total === 0 ? 0 : (v / total) * 100) : v;
      if (part >= 0) {
        segments.push({ from: up, to: up + part });
        up += part;
      } else {
        segments.push({ from: down, to: down + part });
        down += part;
      }
    });
  }
  return out;
}

/** Where a value is written: at its bar's end, inside its part of a stack, straight or turned. */
export type ValuePlace = "end" | "endTurned" | "inside" | "insideTurned";

/**
 * A value at its bar's end (above it, or below a negative one): straight while it fits the bar's
 * slot, so values of neighbouring bars never touch; else turned upright along the bar while the
 * slot is a text line wide and the turned text fits the `room` at the bar's end. Null when it
 * fits neither: the panel leaves it out and says how many values it left out (the tooltip
 * still shows them).
 */
export function endPlace(textWidth: number, slot: number, room: number): ValuePlace | null {
  if (textWidth <= slot) return "end";
  if (slot >= LABEL_LINE && textWidth + VALUE_OFFSET <= room) return "endTurned";
  return null;
}

/**
 * A value inside its part of a stacked bar: straight where the part is a line high and wide
 * enough, else turned where it is a line wide and tall enough; null where neither fits.
 */
export function insidePlace(textWidth: number, width: number, height: number): ValuePlace | null {
  if (textWidth + INSIDE_ROOM <= width && height >= LABEL_LINE) return "inside";
  if (width >= LABEL_LINE && textWidth + INSIDE_ROOM <= height) return "insideTurned";
  return null;
}

interface BarSeries {
  name: string;
  field: Field;
  options: FieldOptions;
  /**
   * The options its values are shown with: without the thresholds unless the bars are coloured
   * by them ("Color by"), so steps set for other uses do not colour the bars.
   */
  display: FieldOptions;
  values: (number | null)[];
  /**
   * The series' colour: the base step's when the bars follow the thresholds, else its own, the
   * scheme's, the monochrome look or the palette.
   */
  look: ColorLook;
}

interface BarData {
  categories: string[];
  series: BarSeries[];
  /** Per category, the row it was made from: the first result that has it, for the interplay. */
  origins: { frame: Frame; row: number }[];
  /** Categories beyond MAX_BARS were left out. */
  truncated: boolean;
}

/**
 * Every result with values takes part, as the time series draws every query: each value field
 * of each result becomes one bar per category, side by side. Categories come from a result's
 * first text field (or its time field, or the row number); results with the same category names
 * share them, so query A's "north" and query B's "north" stand in one group (a name a result has
 * twice is matched in order), and names only a later result has are added after the others.
 */
export function barData(
  frames: readonly Frame[],
  /** `dateLocale` from `useI18n()`: times as category names in the regional format. */
  dateLocale: DateLocale,
  config: FieldConfig = EMPTY_FIELD_CONFIG,
  timeZone: string | null = null,
): BarData | null {
  const sources = frames.filter((f) => valueFields(f).length > 0);
  if (sources.length === 0) {
    return null;
  }
  const categories: string[] = [];
  const origins: { frame: Frame; row: number }[] = [];
  // Where each category name stands, in order, to match a result's names with the earlier ones.
  const places = new Map<string, number[]>();
  let truncated = false;
  const fields: { frame: Frame; field: Field; slots: number[] }[] = [];
  for (const frame of sources) {
    const label: Field | undefined =
      frame.fields.find((f) => f.type === "string") ??
      frame.fields.find((f) => f.type === "time" || f.type === "date");
    const seen = new Map<string, number>();
    // The category of each row of this result; -1 for a row left out.
    const slots: number[] = [];
    for (let row = 0; row < rowCount(frame); row++) {
      const name =
        label === undefined
          ? String(row + 1)
          : formatValue(label.type, label.values[row], dateLocale, timeZone);
      const nth = seen.get(name) ?? 0;
      seen.set(name, nth + 1);
      const at = places.get(name) ?? [];
      let slot = at[nth];
      if (slot === undefined) {
        if (categories.length >= MAX_BARS) {
          truncated = true;
          slots.push(-1);
          continue;
        }
        slot = categories.length;
        categories.push(name);
        origins.push({ frame, row });
        places.set(name, [...at, slot]);
      }
      slots.push(slot);
    }
    for (const field of valueFields(frame)) {
      fields.push({ frame, field, slots });
    }
  }
  const named = fields.map(({ frame, field, slots }) => {
    const options = fieldOptionsFor(field, config);
    const values: (number | null)[] = Array.from({ length: categories.length }, () => null);
    slots.forEach((slot, row) => {
      if (slot >= 0) values[slot] = toNumber(field.values[row]);
    });
    const refId = frameName(frame);
    return {
      entry: { name: displayNameOf(field, options), field, options, values },
      named: {
        name: displayNameOf(field, options),
        field,
        ...(refId === undefined ? {} : { refId }),
        fixed: options.displayName !== undefined,
      },
    };
  });
  // Fields of the same name from several queries ("value" from A, B and C) are told apart; the
  // fields of a single query keep their names as they are.
  const names =
    sources.length > 1
      ? distinctSeriesNames(named.map((n) => n.named))
      : named.map((n) => n.named.name);
  // One series without a colour of its own is drawn in the monochrome look (feel.md section 8);
  // several keep the palette.
  const series = named.map(({ entry }, index) => ({
    ...entry,
    name: names[index] ?? entry.name,
    ...barColors(entry.options, index, named.length),
  }));
  return { categories, series, origins, truncated };
}

/**
 * How one series' bars are coloured. By thresholds, every bar takes the colour of the step its
 * value falls in, and the legend shows the base step's colour; otherwise every bar takes the
 * series' colour, and a value mapping's colour still wins for its values.
 */
export function barColors(
  options: FieldOptions,
  index: number,
  count: number,
): { display: FieldOptions; look: ColorLook } {
  const base = options.thresholds?.steps[0];
  if (colorsByThresholds(options) && base !== undefined) {
    return { display: options, look: stepColor(base) };
  }
  const { thresholds: _steps, ...display } = options;
  return {
    display,
    look: seriesColor(
      options.colorScheme === "thresholds" ? { ...display, colorScheme: "palette" } : display,
      index,
      count,
      count === 1,
    ),
  };
}

const frameIds = new WeakMap<Frame, number>();
let nextFrameId = 0;

/**
 * Which answer the panel shows: one id per result object, so a new result of any query (not only
 * the first) gives a new key, and the same results give the same key on every render.
 */
export function answerKey(frames: readonly Frame[]): string {
  return frames
    .map((frame) => {
      let id = frameIds.get(frame);
      if (id === undefined) {
        id = nextFrameId++;
        frameIds.set(frame, id);
      }
      return id;
    })
    .join(",");
}

function BarPanel({
  frames,
  options,
  title,
  fieldConfig = EMPTY_FIELD_CONFIG,
}: PanelProps<BarOptions>) {
  const { dateLocale, t, timeZone } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const { width, height } = useElementSize(boxRef);
  const probeRef = useRef<HTMLSpanElement>(null);
  const labelFont = useProbeFont(probeRef);
  const config = legacyUnit(fieldConfig, options.unit);
  const data = barData(frames, dateLocale, config, timeZone);
  // Bars chosen to give to other panels (the interplay): each bar is a row of the frame.
  const [chosen, setChosen] = useState<ReadonlySet<number>>(NO_BARS);
  const interplay = useInterplay(() => setChosen(NO_BARS));
  const answer = answerKey(frames);
  const give = interplay.give;
  // What these bars gave is taken back once their rows are gone.
  const takeBack = useEffectEvent(() => {
    if (chosen.size > 0) give?.(null);
  });
  // A new answer of any query has other bars: what was chosen goes, and so does what it gave.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the answer only triggers the reset
  useEffect(() => {
    takeBack();
    setChosen(NO_BARS);
  }, [answer]);
  const onPick =
    give === null || data === null
      ? undefined
      : (index: number, mode: "only" | "toggle") => {
          const next = new Set(mode === "toggle" ? chosen : []);
          if (mode === "toggle" && chosen.has(index)) next.delete(index);
          else if (mode === "only" && chosen.size === 1 && chosen.has(index)) next.clear();
          else next.add(index);
          setChosen(next);
          // Each bar gives the values of the row its category came from, in that result.
          const rowsOf = new Map<Frame, number[]>();
          for (const category of next) {
            const origin = data.origins[category];
            if (origin === undefined) continue;
            rowsOf.set(origin.frame, [...(rowsOf.get(origin.frame) ?? []), origin.row]);
          }
          const { values, capped } = selectionValues(
            [...rowsOf].flatMap(([frame, rows]) =>
              rowPairs(frame, rows, interplay.settings, interplay.keys),
            ),
          );
          give(
            Object.keys(values).length === 0
              ? null
              : { count: next.size, what: "bars", values, capped },
          );
        };
  if (data === null) {
    return <EmptyPanel reason={emptyReason(frames, "noValues")} />;
  }
  const values = data.series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const stacking = options.stacking;
  const stacked = stacking !== "none";
  const log = config.defaults.axisScale === "log";
  // Side by side, bars stand on zero; a log axis has no zero, so they stand on its lower end,
  // which needs the axis first. Stacked parts always start at zero (clamped onto a log axis).
  const stackedSegments = stacked
    ? barSegments(
        data.series.map((s) => s.values),
        data.categories.length,
        stacking,
        0,
        log,
      )
    : null;
  // The value axis from the panel's axis options (linear, log, log around zero, soft limits),
  // over the values, or over the stacks' ends; a stack to 100 % ignores min and max.
  const { min: _min, max: _max, ...free } = config.defaults;
  const axis =
    stackedSegments === null
      ? barAxis(values, config.defaults, 4)
      : barAxis(
          [
            ...stackedSegments.flat().flatMap((s) => (s === null ? [] : [s.to])),
            ...(log ? values.filter((v) => v <= 0) : []),
          ],
          stacking === "percent" ? free : config.defaults,
          4,
        );
  const yMin = axis.min;
  const yMax = axis.max;
  // A log axis has no zero: bars stand on its lower end.
  const base = axis.spec.scale === "log" ? yMin : 0;
  const segments =
    stackedSegments ??
    barSegments(
      data.series.map((s) => s.values),
      data.categories.length,
      "none",
      base,
      axis.spec.scale === "log",
    );
  let low = 0;
  // A loop, not a spread: many series of many bars would overflow the call stack.
  for (const s of segments) for (const part of s) if (part !== null && part.to < low) low = part.to;
  const axisOptions = data.series[0]?.options ?? config.defaults;
  const percentAxis = stacking === "percent";
  const axisUnit = percentAxis
    ? "percent"
    : axisOptions.unit === "none"
      ? undefined
      : axisOptions.unit;
  const measure = (text: string) => labelWidth(text, labelFont);
  // The value axis is as wide as its widest label (or the width set for it), so short labels
  // leave the bars more room, but never wider than a share of the chart: longer labels drop their
  // unit or are shortened.
  const tickTexts = fitAxisLabels(
    axis.ticks,
    axisUnit,
    percentAxis ? undefined : axisOptions.decimals,
    dateLocale,
    Math.max((axis.width ?? Math.floor(width * MAX_AXIS_SHARE)) - AXIS_GAP, 0),
    measure,
    labelFont,
  );
  const axisTicks = axis.ticks.map((tick, index) => ({ tick, text: tickTexts[index] ?? "" }));
  const room = axisRoom(axis, Math.max(0, ...tickTexts.map(measure)));
  const axisLeft = room.left;
  const plotWidth = Math.max(width - axisLeft - room.right, 10);
  const group = plotWidth / data.categories.length;
  // Stacked, each category has one bar as wide as a lone series' bar.
  const slots = barSlots(group, stacked ? 1 : data.series.length);
  // The category names: straight while they fit, else turned or thinned out evenly, never cut
  // at the panel's edge.
  const names =
    options.categoryLabels === "hidden"
      ? null
      : categoryLabels(
          data.categories.map(measure),
          group,
          axisLeft + group / 2,
          height,
          room.right + group / 2,
        );
  const shown = (s: BarSeries, value: number) =>
    displayValue(value, "number", s.display, dateLocale, {
      min: yMin,
      max: yMax,
    });
  // Every bar's value, measured, where values are shown. A stacked part without height (a zero,
  // or a category whose total is zero) has nothing to write in. Stacked to 100 %, a part shows
  // its share as the axis does; the tooltip keeps the value.
  const texts = data.series.map((s, index) =>
    (segments[index] ?? []).map((part, row) => {
      const value = s.values[row];
      if (!options.showValues || part === null || value === null || value === undefined) {
        return null;
      }
      if (stacked && part.from === part.to) return null;
      const text = displayText(
        percentAxis
          ? displayValue(part.to - part.from, "number", { unit: "percent" }, dateLocale)
          : shown(s, value),
      );
      return text === "" ? null : { text, width: measure(text) };
    }),
  );
  // Side by side, values stand at the bars' ends: straight, or turned where the bars are narrow,
  // with room kept above the plot (and below it for negative bars) for the longest of them.
  const endRoom = Math.max(VALUE_ROOM, Math.floor(height * MAX_VALUE_SHARE));
  let roomAbove = 0;
  let roomBelow = 0;
  const endPlaces = texts.map((row, index) =>
    row.map((label, at) => {
      if (stacked || label === null) return null;
      const place = endPlace(label.width, slots.step, endRoom);
      const need = place === "endTurned" ? label.width + VALUE_OFFSET : VALUE_ROOM;
      const part = segments[index]?.[at];
      if (place !== null && part !== null && part !== undefined) {
        if (part.to < 0) roomBelow = Math.max(roomBelow, need);
        else roomAbove = Math.max(roomAbove, need);
      }
      return place;
    }),
  );
  // Values below negative bars need room above the category names (or the bottom edge).
  const valuesBelow =
    options.showValues && !stacked && low < 0 ? Math.max(VALUE_ROOM, roomBelow) : 0;
  const bottom = (names === null ? PAD : names.height) + valuesBelow;
  // Values above the bars need room under the top edge.
  const top = options.showValues && !stacked ? PAD + Math.max(VALUE_ROOM, roomAbove) : PAD;
  const plotHeight = Math.max(height - bottom - top, 10);
  const clampY = (v: number) => Math.min(Math.max(v, yMin), yMax);
  const y = (v: number) => top + plotHeight - axis.fraction(clampY(v)) * plotHeight;
  const nameTop = top + plotHeight + valuesBelow;
  // Stacked, values go inside their parts, where a part holds them.
  const places = stacked
    ? texts.map((row, index) =>
        row.map((label, at) => {
          const part = segments[index]?.[at];
          if (label === null || part === null || part === undefined) return null;
          return insidePlace(label.width, slots.width, Math.abs(y(part.to) - y(part.from)));
        }),
      )
    : endPlaces;
  // Values that fit nowhere are left out, and the panel says how many.
  let left = 0;
  texts.forEach((row, index) => {
    row.forEach((label, at) => {
      if (label !== null && places[index]?.[at] === null) left++;
    });
  });

  const items: ReadoutItem[] = data.categories.map((category, row) => ({
    label: category,
    rows: data.series.map((s) => {
      const value = s.values[row];
      const display = value === null || value === undefined ? undefined : shown(s, value);
      return {
        name: s.name,
        value: display === undefined ? t("dashboards.panels.noValue") : displayText(display),
        ...valueColor(display, s.look),
      };
    }),
  }));

  const legendItems = data.series.map((s) => {
    const { texts, numbers } = legendTexts(
      options.legend.mode === "hidden" ? [] : options.legend.values,
      s.values,
      undefined,
      (value) => displayText(shown(s, value)),
      dateLocale,
      timeZone,
    );
    return {
      name: s.name,
      ...s.look,
      values: texts,
      numbers,
    };
  });
  // One series needs no legend: the title names it.
  const legend =
    data.series.length > 1 ? <Legend items={legendItems} options={options.legend} /> : null;

  return (
    <div className="bar">
      <span className="ts__label visually-hidden" ref={probeRef} aria-hidden="true" />
      <WithLegend placement={options.legend.placement} legend={legend}>
        <Readout
          title={title}
          items={items}
          tooltip={options.tooltip.mode}
          className="bar__plot"
          onPick={onPick}
        >
          {(active, hover) => (
            <div className="bar__box" ref={boxRef}>
              <svg className="bar__svg" width={width} height={height} aria-hidden="true">
                {[...chosen]
                  .filter((row) => row < data.categories.length && row !== active)
                  .map((row) => (
                    <rect
                      key={`chosen-${row}`}
                      className="viz-band bar__chosen"
                      x={axisLeft + row * group}
                      y={top}
                      width={group}
                      height={plotHeight}
                    />
                  ))}
                {active === null ? null : (
                  <rect
                    className="viz-band"
                    x={axisLeft + active * group}
                    y={top}
                    width={group}
                    height={plotHeight}
                  />
                )}
                <ValueAxisMarks
                  axis={axis}
                  ticks={axisTicks}
                  y={y}
                  plotLeft={axisLeft}
                  plotWidth={plotWidth}
                  top={top}
                  plotHeight={plotHeight}
                  boxWidth={width}
                />
                {data.categories.map((category, row) => {
                  const x0 = axisLeft + row * group + slots.offset;
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: categories can repeat; rows cannot
                    <g key={row} onPointerEnter={() => hover(row)}>
                      {data.series.map((s, index) => {
                        const value = s.values[row];
                        const part = segments[index]?.[row];
                        if (
                          value === null ||
                          value === undefined ||
                          part === null ||
                          part === undefined
                        ) {
                          return null;
                        }
                        const barTop = y(Math.max(part.from, part.to));
                        const barBottom = y(Math.min(part.from, part.to));
                        const display = shown(s, value);
                        const look = valueColor(display, s.look);
                        const x = stacked ? x0 : x0 + index * slots.step;
                        const label = texts[index]?.[row] ?? null;
                        const place = places[index]?.[row] ?? null;
                        return (
                          // biome-ignore lint/suspicious/noArrayIndexKey: series order is fixed
                          <FreeColorGroup key={index} freeColor={look.freeColor}>
                            <rect
                              className={`bar__rect ${look.colorClass}`}
                              x={x}
                              y={barTop}
                              width={slots.width}
                              height={Math.max(barBottom - barTop, 1)}
                              onPointerEnter={() => hover(row, index)}
                            />
                            {label === null || place === null ? null : (
                              <BarValue
                                text={label.text}
                                place={place}
                                x={x + slots.width / 2}
                                top={barTop}
                                bottom={barBottom}
                                below={part.to < part.from}
                                colorClass={look.colorClass}
                              />
                            )}
                          </FreeColorGroup>
                        );
                      })}
                      {names === null || row % names.every !== 0 ? null : (
                        <CategoryName
                          text={shortenText(category, names.maxWidth, labelFont)}
                          x={axisLeft + row * group + group / 2}
                          top={nameTop}
                          bottom={height}
                          width={width}
                          turned={names.turned}
                          measure={measure}
                        />
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </Readout>
      </WithLegend>
      {left === 0 ? null : (
        <p className="panel-note">
          {t(left === 1 ? "panels.bar.valuesLeftOut.one" : "panels.bar.valuesLeftOut.other", {
            count: left,
          })}
        </p>
      )}
      {data.truncated ? (
        <p className="panel-note">{t("dashboards.panels.barsTruncated", { count: MAX_BARS })}</p>
      ) : null}
      {axis.skipped === 0 ? null : (
        <p className="panel-note">
          {t(axis.skipped === 1 ? "panels.axis.skipped.one" : "panels.axis.skipped.other", {
            count: axis.skipped,
          })}
        </p>
      )}
    </div>
  );
}

/**
 * One bar's value: at its end (above it, or below a bar that runs down), straight or turned to
 * run away from the bar; or inside its part of a stack, in the text colour for that fill.
 */
function BarValue({
  text,
  place,
  x,
  top,
  bottom,
  below,
  colorClass,
}: {
  text: string;
  place: ValuePlace;
  x: number;
  top: number;
  bottom: number;
  below: boolean;
  colorClass: string;
}) {
  if (place === "inside" || place === "insideTurned") {
    const y = (top + bottom) / 2;
    return (
      <text
        className={`bar__value bar__value--inside ${colorClass}`}
        x={x}
        y={y}
        textAnchor="middle"
        transform={
          place === "insideTurned" ? `rotate(-90 ${x.toFixed(2)} ${y.toFixed(2)})` : undefined
        }
      >
        {text}
      </text>
    );
  }
  if (place === "endTurned") {
    // Upright, reading upwards: it starts just above the bar, or ends just below a bar that runs
    // down.
    const y = below ? bottom + VALUE_OFFSET : top - VALUE_OFFSET;
    return (
      <text
        className="ts__label bar__value"
        x={x}
        y={y}
        textAnchor={below ? "end" : "start"}
        transform={`rotate(-90 ${x.toFixed(2)} ${y.toFixed(2)})`}
      >
        {text}
      </text>
    );
  }
  return (
    <text
      className="ts__label bar__value"
      x={x}
      y={below ? bottom + VALUE_ROOM - VALUE_OFFSET : top - VALUE_OFFSET}
      textAnchor="middle"
    >
      {text}
    </text>
  );
}

/** One category's name under the plot: straight and kept inside the chart, or turned. */
function CategoryName({
  text,
  x,
  top,
  bottom,
  width,
  turned,
  measure,
}: {
  text: string;
  x: number;
  top: number;
  bottom: number;
  width: number;
  turned: boolean;
  measure: (text: string) => number;
}) {
  if (turned) {
    // The name ends under its category and runs down to the left.
    const y = top + TURNED_OFFSET + LABEL_LINE / 2;
    return (
      <text
        className="ts__label"
        x={x}
        y={y}
        textAnchor="end"
        transform={`rotate(-45 ${x.toFixed(2)} ${y.toFixed(2)})`}
      >
        {text}
      </text>
    );
  }
  return (
    <text
      className="ts__label"
      x={clampLabel(x, measure(text), width)}
      y={bottom - 6}
      textAnchor="middle"
    >
      {text}
    </text>
  );
}

function BarEditor({ options, onChange }: PanelEditorProps<BarOptions>) {
  const { t } = useI18n();
  const id = useId();
  return (
    <>
      <CheckboxField
        label={t("dashboards.panels.showValues")}
        checked={options.showValues}
        onChange={(showValues) => onChange({ ...options, showValues })}
      />
      <SelectField
        id={`${id}-stacking`}
        label={t("panels.graph.stack")}
        value={options.stacking}
        choices={STACKINGS.map((s) => [s, t(`panels.graph.stack.${s}`)])}
        onChange={(stacking) => onChange({ ...options, stacking })}
      />
      <SelectField
        id={`${id}-categories`}
        label={t("panels.bar.categoryLabels")}
        value={options.categoryLabels}
        choices={CATEGORY_LABELS.map((c) => [c, t(`panels.bar.categoryLabels.${c}`)])}
        onChange={(categoryLabels) => onChange({ ...options, categoryLabels })}
      />
      <LegendTooltipEditor
        legend={options.legend}
        tooltip={options.tooltip}
        onChange={(legend, tooltip) => onChange({ ...options, legend, tooltip })}
      />
    </>
  );
}

export const barPanel: PanelPlugin<BarOptions> = {
  type: "bar",
  name: "dashboards.panels.bar",
  description: "panels.describe.bar",
  shapes: ["frame"],
  options: parseOptions,
  Panel: BarPanel,
  Editor: BarEditor,
  fieldOptions: [
    "axes",
    "standard",
    "range",
    "thresholds",
    "mappings",
    "color",
    "colorBy",
    "overrides",
  ],
  Preview: BarPreview,
};
