import { useId, useRef } from "react";
import { isRecord } from "../../api/client";
import type { Field, Frame } from "../../api/generated/shapes";
import { useI18n } from "../../i18n/i18n";
import type { DateLocale } from "../../lib/regionalFormat";
import { FreeColorGroup } from "../fieldConfig/FreeColor";
import {
  displayText,
  displayValue,
  EMPTY_FIELD_CONFIG,
  type FieldConfig,
  type FieldOptions,
  fieldOptionsFor,
  matches,
} from "../fieldConfig/fieldConfig";
import { Legend, WithLegend } from "../fieldConfig/Legend";
import { LegendTooltipEditor } from "../fieldConfig/LegendTooltipEditor";
import {
  type LegendOptions,
  parseLegend,
  parseTooltip,
  type TooltipOptions,
} from "../fieldConfig/legendOptions";
import { type ColorLook, colorLook, displayColor, seriesColor } from "../fieldConfig/seriesColor";
import { formatValue, frameName, rowCount, toNumber, valueFields } from "../frame";
import { labelWidth, useProbeFont } from "../measure";
import { PiePreview } from "../picker/previews";
import { Readout } from "../readout";
import { reduceFrames } from "../reduce";
import { CheckboxField, EmptyPanel, emptyReason, SelectField } from "../shared";
import { parseReducer, REDUCERS, type Reducer } from "../stat/reduce";
import type { PanelEditorProps, PanelPlugin, PanelProps } from "../types";
import { useElementSize } from "../useElementSize";
import { nameChars, SliceOrderList } from "./SliceOrderList";
import "../viz.css";

export const PIE_TYPES = ["pie", "donut"] as const;
export const PIE_LABELS = ["none", "percent", "name", "value"] as const;
/** On the slices (where the text fits) or outside the circle next to them. */
export const LABEL_PLACEMENTS = ["inside", "outside"] as const;
/** The legend's columns: each slice's value and its share of the whole. */
export const PIE_LEGEND_VALUES = ["value", "percent"] as const;
export type PieLegendValue = (typeof PIE_LEGEND_VALUES)[number];
/**
 * The order of the slices, clockwise from twelve o'clock: as the data gives them, by value, by
 * name, or a list of names of one's own (`sliceNames`).
 */
export const SLICE_ORDERS = ["data", "valueDesc", "valueAsc", "name", "manual"] as const;
export type SliceOrder = (typeof SLICE_ORDERS)[number];
/** Names the own order lists at most, each at most this long (the server's bounds). */
export const MAX_ORDER_NAMES = 100;
export const MAX_ORDER_NAME_CHARS = 200;

export interface PieOptions {
  pieType: (typeof PIE_TYPES)[number];
  reducer: Reducer;
  /** Text on or beside each slice. */
  labels: (typeof PIE_LABELS)[number];
  labelPlacement: (typeof LABEL_PLACEMENTS)[number];
  legend: LegendOptions;
  /** The legend's values, in this order. */
  legendValues: PieLegendValue[];
  tooltip: TooltipOptions;
  sliceOrder: SliceOrder;
  /** The own order by slice name (`manual`); slices not listed follow in data order. */
  sliceNames: string[];
}

function parseOptions(stored: unknown): PieOptions {
  const value = isRecord(stored) ? stored : {};
  return {
    pieType: PIE_TYPES.find((p) => p === value.pieType) ?? "pie",
    reducer: parseReducer(value.reducer),
    labels: PIE_LABELS.find((l) => l === value.labels) ?? "percent",
    labelPlacement: LABEL_PLACEMENTS.find((p) => p === value.labelPlacement) ?? "inside",
    legend: parseLegend(value),
    // In the stored order, each once; the server refuses repeats.
    legendValues: Array.isArray(value.legendValues)
      ? [
          ...new Set(
            (value.legendValues as unknown[]).filter((v): v is PieLegendValue =>
              PIE_LEGEND_VALUES.some((known) => known === v),
            ),
          ),
        ]
      : [...PIE_LEGEND_VALUES],
    tooltip: parseTooltip(value),
    sliceOrder: SLICE_ORDERS.find((o) => o === value.sliceOrder) ?? "data",
    // Each name once, within the bounds; the server refuses repeats and longer lists.
    sliceNames: Array.isArray(value.sliceNames)
      ? [
          ...new Set(
            (value.sliceNames as unknown[]).filter(
              (n): n is string => typeof n === "string" && nameChars(n) <= MAX_ORDER_NAME_CHARS,
            ),
          ),
        ].slice(0, MAX_ORDER_NAMES)
      : [],
  };
}

/** Slices beyond this many are summed into one "other" slice, so every slice stays readable. */
export const MAX_SLICES = 20;

export interface Slice {
  name: string;
  /** The slice that sums up the smallest ones; its name comes from the catalog. */
  other?: boolean;
  value: number;
  options: FieldOptions;
  /**
   * The slice's colour where a value gives it one (mapping, threshold step) or its options have
   * one of their own (fixed colour, from the defaults or an override); else none, and the
   * colour scheme or the palette colours it by its place (`sliceLook`).
   */
  look: ColorLook | undefined;
  /**
   * The slice's place in the data, which gives it its palette colour: a slice keeps its colour
   * whatever the order it is drawn in. Absent: its place in the list it is in.
   */
  place?: number;
}

/**
 * The slices in the order the panel draws them. Every slice keeps its place in the data
 * (`place`), so its colour stays the same in every order. The slice that sums up the smallest
 * ones stays last. By name compares as people read (numbers in names by their value); the own
 * order puts the listed names first, in the list's order, and the rest after them in data order.
 */
export function orderSlices(
  slices: readonly Slice[],
  order: SliceOrder,
  names: readonly string[],
  language: string,
): Slice[] {
  const placed = slices.map((slice, place) => ({ ...slice, place }));
  const other = placed.filter((slice) => slice.other === true);
  const rest = placed.filter((slice) => slice.other !== true);
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  const sorted = [...rest];
  switch (order) {
    case "valueDesc":
      sorted.sort((a, b) => b.value - a.value || a.place - b.place);
      break;
    case "valueAsc":
      sorted.sort((a, b) => a.value - b.value || a.place - b.place);
      break;
    case "name":
      sorted.sort((a, b) => collator.compare(a.name, b.name) || a.place - b.place);
      break;
    case "manual": {
      const at = new Map(names.map((name, index) => [name, index]));
      const rank = (slice: Slice) => at.get(slice.name) ?? names.length;
      sorted.sort((a, b) => rank(a) - rank(b) || a.place - b.place);
      break;
    }
    default:
      break;
  }
  return [...sorted, ...other];
}

/** The names of the slices as the data gives them, for the editor's own order. */
export function sliceNamesOf(
  frames: readonly Frame[],
  config: FieldConfig,
  options: PieOptions,
  dateLocale: DateLocale,
): string[] {
  return pieSlices(frames, config, options.reducer, dateLocale)
    .filter((slice) => slice.other !== true)
    .map((slice) => slice.name);
}

/** A colour the options set for the slice itself: the fixed colour of the defaults or an override. */
function ownColor(options: FieldOptions): ColorLook | undefined {
  return options.color === undefined ? undefined : colorLook(options.color);
}

/**
 * The options of one row's slice: each row of a result of categories is a slice of its own, so
 * an override applies where it matches the value field or the slice's name (the row's category,
 * such as "Nord"), in the usual order, a later one winning property by property. An override for
 * the field colours all of its slices; one for a name colours that slice.
 */
function rowOptions(field: Field, name: string, config: FieldConfig): FieldOptions {
  const slice: Field = { name, type: field.type, values: [] };
  // The overrides that apply, in their order, each made to match the field itself.
  const overrides = config.overrides
    .filter((o) => matches(o.matcher, field) || matches(o.matcher, slice))
    .map((o) => ({ ...o, matcher: { type: "name" as const, value: field.name } }));
  return fieldOptionsFor(field, { defaults: config.defaults, overrides });
}

/**
 * The colour of the slice at `index` of `count`, as every panel decides a series' colour
 * (`seriesColor`): its own (value, fixed colour), else the scheme (one colour, a ramp, the
 * threshold base), else the palette by its place.
 */
export function sliceLook(slice: Slice, index: number, count: number): ColorLook {
  return slice.look ?? seriesColor(slice.options, index, count, false);
}

/** A result of categories: a text field, several rows and a value field. */
function byRows(frame: Frame): boolean {
  return (
    rowCount(frame) > 1 &&
    frame.fields.some((field) => field.type === "string") &&
    valueFields(frame).length > 0
  );
}

/**
 * Slices of the same name from several results ("Nord" of query A and of query B) are told apart
 * by their query's reference id ("Nord (A)"), or by the result's position when the ids are not
 * known or repeat, as the bar chart names its series. Names within one result stay as they are.
 */
function distinctSliceNames(slices: Slice[], sources: readonly Frame[]): void {
  const results = [...new Set(sources)];
  const refIds = results.map((frame) => frameName(frame));
  const byRef = refIds.every((r) => r !== undefined) && new Set(refIds).size === results.length;
  const from = new Map<string, Set<Frame>>();
  sources.forEach((frame, index) => {
    const name = (slices[index] as Slice).name;
    from.set(name, (from.get(name) ?? new Set()).add(frame));
  });
  sources.forEach((frame, index) => {
    const slice = slices[index] as Slice;
    if ((from.get(slice.name)?.size ?? 0) < 2) return;
    const at = results.indexOf(frame);
    slice.name = `${slice.name} (${byRef ? refIds[at] : at + 1})`;
  });
}

/**
 * The slices, from every result: a result with a text field and several rows gives one slice
 * per row of its first value field (the text names it); every other result one slice per value
 * field, reduced. Negative and missing values have no share of a whole and are left out.
 */
export function pieSlices(
  frames: readonly Frame[],
  config: FieldConfig,
  reducer: Reducer,
  /** `dateLocale` from `useI18n()`: numbers in its language, times in its regional format. */
  dateLocale: DateLocale,
): Slice[] {
  const slices: Slice[] = [];
  // The result each slice of categories comes from.
  const sources: Frame[] = [];
  const categories = frames.filter(byRows);
  for (const frame of categories) {
    const label = frame.fields.find((field) => field.type === "string");
    const field = valueFields(frame)[0];
    if (label === undefined || field === undefined) continue;
    for (let row = 0; row < rowCount(frame); row++) {
      const value = toNumber(field.values[row]);
      if (value === null || value <= 0) continue;
      const name = formatValue(label.type, label.values[row], dateLocale);
      const options = rowOptions(field, name, config);
      const display = displayValue(field.values[row], field.type, options, dateLocale);
      slices.push({ name, value, options, look: displayColor(display) ?? ownColor(options) });
      sources.push(frame);
    }
  }
  distinctSliceNames(slices, sources);
  const others = frames.filter((frame) => !byRows(frame));
  for (const item of reduceFrames(others, config, reducer, dateLocale)) {
    const value = item.display.numeric;
    if (value === null || value <= 0) continue;
    slices.push({
      name: item.name,
      value,
      options: item.options,
      look: displayColor(item.display) ?? ownColor(item.options),
    });
  }
  if (slices.length <= MAX_SLICES) {
    return slices;
  }
  const kept = [...slices].sort((a, b) => b.value - a.value);
  const rest = kept.slice(MAX_SLICES - 1);
  return [
    ...kept.slice(0, MAX_SLICES - 1),
    {
      name: "",
      other: true,
      value: rest.reduce((sum, s) => sum + s.value, 0),
      options: rest[0]?.options ?? {},
      look: colorLook("neutral"),
    },
  ];
}

const CX = 120;
const CY = 120;
const RADIUS = 92;
const HOLE = 56;
/** From the circle to its labels, a label's half height, and the active slice's shift, in px. */
const LABEL_OFFSET = 10;
const LABEL_HALF_HEIGHT = 8;
const ACTIVE_SHIFT = 6;
const MIN_RADIUS = 12;
/** Height of a label's line, and the room kept around a label on its slice, in px. */
const LABEL_HEIGHT = 14;
const LABEL_ROOM = 8;
/** A label on a pie sits at this share of the radius, where the slice is wide enough. */
const INSIDE_AT = 0.64;

/**
 * Where a label goes on its slice, or null when it does not fit there: at the middle of the
 * ring for a donut, a little outside the middle for a pie. The label is horizontal text, so its
 * box (with a little room around it) is tested corner by corner: every corner has to lie inside
 * the ring and within the slice's angles, wherever on the circle the slice is.
 */
export function insideLabel(
  arc: { from: number; to: number },
  inner: number,
  outer: number,
  textWidth: number,
): { radius: number } | null {
  const radius = inner > 0 ? (inner + outer) / 2 : outer * INSIDE_AT;
  const mid = (arc.from + arc.to) / 2;
  const x = radius * Math.sin(mid);
  const y = -radius * Math.cos(mid);
  const halfWidth = (textWidth + LABEL_ROOM) / 2;
  const halfHeight = (LABEL_HEIGHT + LABEL_ROOM) / 2;
  const whole = arc.to - arc.from >= Math.PI * 2 - 1e-9;
  const TURN = Math.PI * 2;
  const inside = (px: number, py: number) => {
    const distance = Math.hypot(px, py);
    if (distance > outer || distance < inner) return false;
    if (whole) return true;
    // Angles clockwise from twelve o'clock, as the slices are drawn.
    const angle = (((Math.atan2(px, -py) - arc.from) % TURN) + TURN) % TURN;
    return angle <= arc.to - arc.from;
  };
  const fits = [-1, 1].every((sx) =>
    [-1, 1].every((sy) => inside(x + sx * halfWidth, y + sy * halfHeight)),
  );
  return fits ? { radius } : null;
}

/**
 * The circle in the box's own pixels: as large as the box allows once the widest label fits
 * beside it, so labels stay inside the panel at the text size of every other label.
 */
export function pieGeometry(
  width: number,
  height: number,
  labelWidth: number,
): { cx: number; cy: number; radius: number } {
  const room = labelWidth > 0 ? LABEL_OFFSET + ACTIVE_SHIFT : ACTIVE_SHIFT;
  const radius = Math.max(
    Math.min(
      width / 2 - room - labelWidth,
      height / 2 - room - (labelWidth > 0 ? LABEL_HALF_HEIGHT * 2 : 0),
    ),
    MIN_RADIUS,
  );
  return { cx: width / 2, cy: height / 2, radius };
}

/** Outside labels are drawn only while the circle keeps at least this radius in px ... */
const MIN_LABELED_RADIUS = 32;
/** ... and at least this share of the radius it would have without them. */
const MIN_LABELED_SHARE = 0.5;

/**
 * Whether labels of this width fit outside the circle: only while the circle beside them keeps
 * a readable size. In a narrow panel the circle wins and the labels give way.
 */
export function outsideLabelsFit(width: number, height: number, labelWidth: number): boolean {
  if (labelWidth <= 0) {
    return true;
  }
  const bare = pieGeometry(width, height, 0).radius;
  const labeled = pieGeometry(width, height, labelWidth).radius;
  return labeled >= MIN_LABELED_RADIUS && labeled >= bare * MIN_LABELED_SHARE;
}

/** A slice as an SVG path between two angles (radians from twelve o'clock, clockwise). */
export function slicePath(
  from: number,
  to: number,
  inner: number,
  outer = RADIUS,
  cx = CX,
  cy = CY,
): string {
  const at = (r: number, a: number) =>
    `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`;
  // A full circle cannot be one arc; it is drawn as two halves.
  if (to - from >= Math.PI * 2 - 1e-9) {
    const mid = from + Math.PI;
    const ring = `M${at(outer, from)}A${outer} ${outer} 0 1 1 ${at(outer, mid)}A${outer} ${outer} 0 1 1 ${at(outer, from)}Z`;
    return inner > 0
      ? `${ring}M${at(inner, from)}A${inner} ${inner} 0 1 0 ${at(inner, mid)}A${inner} ${inner} 0 1 0 ${at(inner, from)}Z`
      : ring;
  }
  const large = to - from > Math.PI ? 1 : 0;
  if (inner <= 0) {
    return `M${cx} ${cy}L${at(outer, from)}A${outer} ${outer} 0 ${large} 1 ${at(outer, to)}Z`;
  }
  return `M${at(outer, from)}A${outer} ${outer} 0 ${large} 1 ${at(outer, to)}L${at(inner, to)}A${inner} ${inner} 0 ${large} 0 ${at(inner, from)}Z`;
}

function PiePanel({
  frames,
  options,
  title,
  fieldConfig = EMPTY_FIELD_CONFIG,
}: PanelProps<PieOptions>) {
  const { dateLocale, t, language } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const { width, height } = useElementSize(boxRef);
  const probeRef = useRef<HTMLSpanElement>(null);
  const labelFont = useProbeFont(probeRef);
  const slices = orderSlices(
    pieSlices(frames, fieldConfig, options.reducer, dateLocale),
    options.sliceOrder,
    options.sliceNames,
    language,
  );
  if (slices.length === 0) {
    return <EmptyPanel reason={emptyReason(frames, "noValues")} />;
  }
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  const percent = new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 1 });
  const nameOf = (slice: Slice) => (slice.other === true ? t("panels.pie.other") : slice.name);
  const valueText = (slice: Slice) =>
    displayText(displayValue(slice.value, "number", slice.options, dateLocale));
  const lookOf = (slice: Slice, index: number): ColorLook =>
    sliceLook(slice, slice.place ?? index, slices.length);
  let angle = 0;
  const arcs = slices.map((slice) => {
    const from = angle;
    angle += (slice.value / total) * Math.PI * 2;
    return { from, to: angle };
  });
  const inside = options.labelPlacement === "inside";
  // Labels for slices wide enough to carry one; outside ones are measured to size the circle
  // around them, inside ones are kept only where they fit their slice.
  const texts = slices.map((slice, index) => {
    const arc = arcs[index] as { from: number; to: number };
    if (options.labels === "none" || (!inside && arc.to - arc.from < 0.25)) return null;
    return options.labels === "percent"
      ? percent.format(slice.value / total)
      : options.labels === "name"
        ? nameOf(slice)
        : valueText(slice);
  });
  const measured = inside
    ? 0
    : Math.max(0, ...texts.map((text) => (text === null ? 0 : labelWidth(text, labelFont))));
  // Outside labels that would shrink the circle to a dot are left out; the legend and the
  // tooltip still name every slice.
  const outsideFits = outsideLabelsFit(width, height, measured);
  const widest = outsideFits ? measured : 0;
  const { cx, cy, radius } = pieGeometry(width, height, widest);
  const inner = options.pieType === "donut" ? (radius * HOLE) / RADIUS : 0;
  const labels = texts.map((text, index) => {
    if (text === null) return null;
    const arc = arcs[index] as { from: number; to: number };
    if (!inside) return outsideFits ? { text, radius: radius + LABEL_OFFSET } : null;
    const place = insideLabel(arc, inner, radius, labelWidth(text, labelFont));
    return place === null ? null : { text, radius: place.radius };
  });

  const items = slices.map((slice, index) => ({
    label: "",
    rows: [
      {
        name: nameOf(slice),
        value: `${valueText(slice)} (${percent.format(slice.value / total)})`,
        ...lookOf(slice, index),
      },
    ],
  }));
  const legend = (
    <Legend
      options={options.legend}
      columns={options.legendValues.map((key) => ({ key, label: t(`panels.pie.${key}`) }))}
      items={slices.map((slice, index) => ({
        name: nameOf(slice),
        ...lookOf(slice, index),
        values: { value: valueText(slice), percent: percent.format(slice.value / total) },
      }))}
    />
  );

  return (
    <WithLegend placement={options.legend.placement} legend={legend}>
      <Readout title={title} items={items} tooltip={options.tooltip.mode} className="pie">
        {(active, hover) => (
          <div className="pie__box" ref={boxRef}>
            <span className="pie__label visually-hidden" ref={probeRef} aria-hidden="true" />
            <svg className="pie__svg" width={width} height={height} aria-hidden="true">
              {slices.map((slice, index) => {
                const arc = arcs[index] as { from: number; to: number };
                // The active slice moves out a little along its middle, a quiet highlight.
                const mid = (arc.from + arc.to) / 2;
                const shift = active === index ? ACTIVE_SHIFT : 0;
                const look = lookOf(slice, index);
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: slices keep their order
                  <FreeColorGroup key={index} freeColor={look.freeColor}>
                    <path
                      className={`pie__slice ${look.colorClass}`}
                      d={slicePath(arc.from, arc.to, inner, radius, cx, cy)}
                      transform={
                        shift === 0
                          ? undefined
                          : `translate(${(shift * Math.sin(mid)).toFixed(2)} ${(-shift * Math.cos(mid)).toFixed(2)})`
                      }
                      onPointerEnter={() => hover(index)}
                    />
                  </FreeColorGroup>
                );
              })}
              {labels.map((label, index) => {
                if (label === null) return null;
                const arc = arcs[index] as { from: number; to: number };
                const mid = (arc.from + arc.to) / 2;
                // An inside label moves out with its slice when that is active.
                const r = label.radius + (inside && active === index ? ACTIVE_SHIFT : 0);
                const x = cx + r * Math.sin(mid);
                const y = cy - r * Math.cos(mid);
                const anchor = inside || Math.abs(x - cx) < 8 ? "middle" : x > cx ? "start" : "end";
                const look = lookOf(slices[index] as Slice, index);
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: slices keep their order
                  <FreeColorGroup key={index} freeColor={inside ? look.freeColor : null}>
                    <text
                      className={
                        inside ? `pie__label pie__label--inside ${look.colorClass}` : "pie__label"
                      }
                      x={x.toFixed(2)}
                      y={y.toFixed(2)}
                      textAnchor={anchor}
                    >
                      {label.text}
                    </text>
                  </FreeColorGroup>
                );
              })}
            </svg>
          </div>
        )}
      </Readout>
    </WithLegend>
  );
}

function PieEditor({ options, onChange, sliceNames }: PanelEditorProps<PieOptions>) {
  const { t } = useI18n();
  const id = useId();
  return (
    <>
      <SelectField
        id={`${id}-type`}
        label={t("panels.pie.type")}
        value={options.pieType}
        choices={PIE_TYPES.map((p) => [p, t(`panels.pie.type.${p}`)])}
        onChange={(pieType) => onChange({ ...options, pieType })}
      />
      <SelectField
        id={`${id}-reducer`}
        label={t("dashboards.panels.reducer")}
        hint={t("panels.pie.reducerHint")}
        value={options.reducer}
        choices={REDUCERS.map((r) => [r, t(`dashboards.panels.reducer.${r}`)])}
        onChange={(reducer) => onChange({ ...options, reducer })}
      />
      <SelectField
        id={`${id}-order`}
        label={t("panels.pie.sliceOrder")}
        hint={t("panels.pie.sliceOrderHint")}
        value={options.sliceOrder}
        choices={SLICE_ORDERS.map((o) => [o, t(`panels.pie.sliceOrder.${o}`)])}
        onChange={(sliceOrder) => onChange({ ...options, sliceOrder })}
      />
      {options.sliceOrder === "manual" ? (
        <SliceOrderList
          value={options.sliceNames}
          preview={sliceNames}
          max={MAX_ORDER_NAMES}
          maxChars={MAX_ORDER_NAME_CHARS}
          onChange={(names) =>
            onChange({
              ...options,
              // A name longer than the server takes keeps its data place instead.
              sliceNames: names.filter((name) => nameChars(name) <= MAX_ORDER_NAME_CHARS),
            })
          }
        />
      ) : null}
      <SelectField
        id={`${id}-labels`}
        label={t("panels.pie.labels")}
        value={options.labels}
        choices={PIE_LABELS.map((l) => [l, t(`panels.pie.labels.${l}`)])}
        onChange={(labels) => onChange({ ...options, labels })}
      />
      {options.labels === "none" ? null : (
        <SelectField
          id={`${id}-placement`}
          label={t("panels.pie.labelPlacement")}
          hint={t("panels.pie.labelPlacementHint")}
          value={options.labelPlacement}
          choices={LABEL_PLACEMENTS.map((p) => [p, t(`panels.pie.labelPlacement.${p}`)])}
          onChange={(labelPlacement) => onChange({ ...options, labelPlacement })}
        />
      )}
      <LegendTooltipEditor
        legend={options.legend}
        tooltip={options.tooltip}
        withValues={false}
        onChange={(legend, tooltip) => onChange({ ...options, legend, tooltip })}
        legendValues={
          <fieldset className="viz-editor__group">
            <legend className="field__label">{t("panels.legend.values")}</legend>
            {PIE_LEGEND_VALUES.map((value) => (
              <CheckboxField
                key={value}
                label={t(`panels.pie.${value}`)}
                checked={options.legendValues.includes(value)}
                onChange={(checked) =>
                  onChange({
                    ...options,
                    // The order stays as chosen; a checked value joins at the end.
                    legendValues: checked
                      ? [...options.legendValues.filter((v) => v !== value), value]
                      : options.legendValues.filter((v) => v !== value),
                  })
                }
              />
            ))}
          </fieldset>
        }
      />
    </>
  );
}

export const pieChartPanel: PanelPlugin<PieOptions> = {
  type: "piechart",
  name: "panels.type.piechart",
  description: "panels.describe.piechart",
  shapes: ["frame"],
  options: parseOptions,
  Panel: PiePanel,
  Editor: PieEditor,
  fieldOptions: ["standard", "mappings", "color", "overrides"],
  Preview: PiePreview,
};
