import { useId, useRef } from "react";
import { isRecord } from "../../api/client";
import type { Field, Frame } from "../../api/generated/shapes";
import { useI18n } from "../../i18n/i18n";
import { FreeColorGroup, FreeColorItem } from "../fieldConfig/FreeColor";
import { EMPTY_FIELD_CONFIG } from "../fieldConfig/fieldConfig";
import { type ColorLook, colorLook, displayColor } from "../fieldConfig/seriesColor";
import { legacyUnit } from "../fieldConfig/upgrade";
import { timeField, toNumber } from "../frame";
import { StatPreview } from "../picker/previews";
import { reduceFrames, toneName } from "../reduce";
import { EmptyPanel, emptyReason, SelectField } from "../shared";
import { useStyleVars } from "../styleVars";
import { seriesPath, valueExtent } from "../timeseries/series";
import type { PanelEditorProps, PanelPlugin, PanelProps } from "../types";
import { useElementSize } from "../useElementSize";
import { parseReducer, REDUCERS, type Reducer } from "./reduce";
import "../viz.css";

export { REDUCERS, type Reducer, reduceField } from "./reduce";

export const COLOR_MODES = ["none", "value", "background"] as const;
export const GRAPH_MODES = ["none", "area"] as const;
export const TEXT_MODES = ["auto", "value", "valueAndName", "name"] as const;

export interface StatOptions {
  reducer: Reducer;
  /** Colors the value or the background by thresholds and mappings. */
  colorMode: (typeof COLOR_MODES)[number];
  /** A trend line with a filled area under the value. */
  graphMode: (typeof GRAPH_MODES)[number];
  /** auto shows names only when there are several values. */
  textMode: (typeof TEXT_MODES)[number];
  /** A unit typed before the field options existed; the field options' unit wins. */
  unit?: string;
}

function parseOptions(stored: unknown): StatOptions {
  const value = isRecord(stored) ? stored : {};
  const options: StatOptions = {
    reducer: parseReducer(value.reducer),
    colorMode: COLOR_MODES.find((m) => m === value.colorMode) ?? "none",
    // Before graphMode, `sparkline: false` turned the trend line off.
    graphMode:
      GRAPH_MODES.find((m) => m === value.graphMode) ??
      (value.sparkline === false ? "none" : "area"),
    textMode: TEXT_MODES.find((m) => m === value.textMode) ?? "auto",
  };
  if (typeof value.unit === "string" && value.unit !== "") {
    options.unit = value.unit;
  }
  return options;
}

const SPARK_WIDTH = 200;
const SPARK_HEIGHT = 40;

function Sparkline({ frame, field, look }: { frame: Frame; field: Field; look: ColorLook }) {
  const time = timeField(frame);
  if (time === undefined) {
    return null;
  }
  const times = Float64Array.from(time.values, (v) => toNumber(v) ?? Number.NaN);
  const values = Float64Array.from(field.values, (v) => toNumber(v) ?? Number.NaN);
  const series = { name: field.name, times, values };
  const extent = valueExtent([series]);
  const first = times[0] ?? 0;
  const last = times.at(-1) ?? 1;
  if (extent === null || times.length < 2) {
    return null;
  }
  const span = extent.max - extent.min || 1;
  const d = seriesPath(
    series,
    {
      x: (t) => ((t - first) / (last - first || 1)) * SPARK_WIDTH,
      y: (v) => SPARK_HEIGHT - 2 - ((v - extent.min) / span) * (SPARK_HEIGHT - 4),
    },
    SPARK_WIDTH,
  );
  // The area closes the line along the bottom; a gap in the data leaves the area open there.
  const area = d.includes("M", 1) ? "" : `${d}L${SPARK_WIDTH} ${SPARK_HEIGHT}L0 ${SPARK_HEIGHT}Z`;
  return (
    <svg
      className="stat__sparkline"
      viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <FreeColorGroup className={look.colorClass} freeColor={look.freeColor}>
        {area === "" ? null : <path className="stat__area" d={area} />}
        <path className="stat__spark" d={d} />
      </FreeColorGroup>
    </svg>
  );
}

/** The gap between values (--space-3, three quarters of a rem). */
const STAT_GAP_REM = 0.75;
/** A value's box needs this height (px) for its trend line under name and value ... */
const SPARKLINE_FROM = 112;
/** ... and this height and width (px) for the large number. */
const LARGE_FROM_HEIGHT = 72;
const LARGE_FROM_WIDTH = 128;

/**
 * Heights in rem from the type and space tokens. A name above its value needs the name's line
 * (--font-size-sm at --line-height), the gap (--space-1), the small value's line (--font-size-xl
 * at --line-height-tight) and the padding (2 x --space-2): 4.03rem, rounded up to an eighth.
 * A unit test holds both against tokens.css.
 */
export const NAME_FROM_REM = 4.125;
/** The small value's line and the padding around it: 1.5625rem + 1rem. */
export const PADDED_FROM_REM = 2.5625;

export interface StatLayout {
  columns: number;
  /** The trend lines are left out: the values need the height. */
  compact: boolean;
  /** The values are written smaller. */
  small: boolean;
  /** The names give way to the values (they stay readable to screen readers and on hover). */
  nameless: boolean;
  /** Even the small value with its padding does not fit: no padding, the body type size. */
  tiny: boolean;
}

/**
 * How several values share a panel: the number of columns that gives each value the largest box
 * (a value reads best about twice as wide as high), so two values in a short panel stand side
 * by side instead of the second being cut off below the first. Where a box is still short, the
 * trend lines, the large number, the names and then the padding give way, so name and value are
 * never cut through.
 */
export function statLayout(count: number, width: number, height: number, rem = 16): StatLayout {
  const gap = STAT_GAP_REM * rem;
  let best = { columns: 1, score: -1, cellWidth: width, cellHeight: height };
  for (let columns = 1; columns <= Math.max(count, 1); columns++) {
    const rows = Math.ceil(count / columns);
    const cellWidth = (width - gap * (columns - 1)) / columns;
    const cellHeight = (height - gap * (rows - 1)) / rows;
    const score = Math.min(cellWidth, cellHeight * 2);
    if (score > best.score) {
      best = { columns, score, cellWidth, cellHeight };
    }
  }
  // Not measured yet (a height of 0): nothing gives way, so the first frame does not jump.
  const measured = height > 0;
  return {
    columns: best.columns,
    compact: best.cellHeight < SPARKLINE_FROM,
    small: best.cellHeight < LARGE_FROM_HEIGHT || best.cellWidth < LARGE_FROM_WIDTH,
    nameless: measured && best.cellHeight < NAME_FROM_REM * rem,
    tiny: measured && best.cellHeight < PADDED_FROM_REM * rem,
  };
}

function StatPanel({ frames, options, fieldConfig = EMPTY_FIELD_CONFIG }: PanelProps<StatOptions>) {
  const { dateLocale, t, timeZone } = useI18n();
  const listRef = useRef<HTMLUListElement>(null);
  // The root font size comes with the measured size, never read while rendering (see WithLegend).
  const { width, height, rem } = useElementSize(listRef);
  const config = legacyUnit(fieldConfig, options.unit);
  const items = reduceFrames(frames, config, options.reducer, dateLocale, timeZone);
  const layout = statLayout(items.length, width, height, rem);
  useStyleVars(listRef, { "--stat-columns": layout.columns });
  if (items.length === 0) {
    return <EmptyPanel reason={emptyReason(frames, "noValues")} />;
  }
  const showName =
    options.textMode === "valueAndName" ||
    options.textMode === "name" ||
    (options.textMode === "auto" && items.length > 1);
  const showValue = options.textMode !== "name";
  return (
    <ul
      ref={listRef}
      className={[
        "stat",
        layout.compact ? "stat--compact" : "",
        layout.small ? "stat--small" : "",
        layout.tiny ? "stat--tiny" : "",
      ]
        .filter((c) => c !== "")
        .join(" ")}
    >
      {items.map((item) => {
        // The field's own colour, a free one included; a mapping or threshold step wins over it.
        const own = item.options.color === undefined ? undefined : colorLook(item.options.color);
        const look = displayColor(item.display) ?? own;
        const colored = options.colorMode !== "none" && look !== undefined;
        const classes = [
          "stat__item",
          colored ? look.colorClass : "",
          colored && options.colorMode === "background" ? "stat__item--background" : "",
          colored && options.colorMode === "value" ? "stat__item--value" : "",
        ].join(" ");
        const text = item.display.text === "" ? "–" : item.display.text;
        const state = toneName(item.display.tone);
        return (
          <FreeColorItem
            key={item.index}
            className={classes}
            freeColor={colored ? look.freeColor : null}
          >
            {showName ? (
              <span
                className={layout.nameless && showValue ? "visually-hidden" : "stat__name truncate"}
                title={item.name}
              >
                {item.name}
              </span>
            ) : null}
            {showValue ? (
              <span
                className="stat__value"
                title={showName && layout.nameless ? item.name : undefined}
              >
                {text}
                {item.display.suffix === "" || item.display.text === "" ? null : (
                  <span className="stat__unit">{`\u00a0${item.display.suffix}`}</span>
                )}
                {state === undefined ? null : (
                  <span className="visually-hidden">{` (${t(state)})`}</span>
                )}
              </span>
            ) : null}
            {options.graphMode === "area" ? (
              <Sparkline
                frame={item.frame}
                field={item.field}
                look={own ?? (colored ? look : colorLook(undefined, item.index))}
              />
            ) : null}
          </FreeColorItem>
        );
      })}
    </ul>
  );
}

function StatEditor({ options, onChange }: PanelEditorProps<StatOptions>) {
  const { t } = useI18n();
  const id = useId();
  return (
    <>
      <SelectField
        id={`${id}-reducer`}
        label={t("dashboards.panels.reducer")}
        value={options.reducer}
        choices={REDUCERS.map((r) => [r, t(`dashboards.panels.reducer.${r}`)])}
        onChange={(reducer) => onChange({ ...options, reducer })}
      />
      <SelectField
        id={`${id}-color`}
        label={t("panels.stat.colorMode")}
        value={options.colorMode}
        choices={COLOR_MODES.map((m) => [m, t(`panels.stat.colorMode.${m}`)])}
        onChange={(colorMode) => onChange({ ...options, colorMode })}
      />
      <SelectField
        id={`${id}-graph`}
        label={t("panels.stat.graphMode")}
        value={options.graphMode}
        choices={GRAPH_MODES.map((m) => [m, t(`panels.stat.graphMode.${m}`)])}
        onChange={(graphMode) => onChange({ ...options, graphMode })}
      />
      <SelectField
        id={`${id}-text`}
        label={t("panels.stat.textMode")}
        value={options.textMode}
        choices={TEXT_MODES.map((m) => [m, t(`panels.stat.textMode.${m}`)])}
        onChange={(textMode) => onChange({ ...options, textMode })}
      />
    </>
  );
}

export const statPanel: PanelPlugin<StatOptions> = {
  type: "stat",
  name: "dashboards.panels.stat",
  description: "panels.describe.stat",
  shapes: ["frame"],
  options: parseOptions,
  Panel: StatPanel,
  Editor: StatEditor,
  fieldOptions: ["standard", "range", "thresholds", "mappings", "color", "overrides"],
  Preview: StatPreview,
};
