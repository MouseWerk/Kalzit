import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "../../components/Icon";
import { useI18n } from "../../i18n/i18n";
import { isComposingKey } from "../../lib/ime";
import { matchesShortcut, shortcutProps } from "../../shortcuts/registry";
import {
  DEFAULT_THRESHOLDS,
  displayText,
  displayValue,
  EMPTY_FIELD_CONFIG,
  type FieldConfig,
} from "../fieldConfig/fieldConfig";
import { HEAT_STEPS } from "../heatmap/index";
import { usePanelHost } from "../host";
import { Readout, type ReadoutItem, type ReadoutRow } from "../readout";
import { EmptyPanel } from "../shared";
import type { PanelProps } from "../types";
import { useElementSize } from "../useElementSize";
import { useThemeVersion } from "../useThemeVersion";
import {
  bundleDistance,
  type ClusterLevel,
  levelFor,
  SINGLE_POINTS,
  type WorldCluster,
} from "./cluster";
import { type CountryIndex, countryName, loadCountries } from "./countries";
import { toneClass } from "./graphStyle";
import { MAX_ALIASES, type MapLayer, type MapOptions } from "./options";
import { OUTLINE_UNITS } from "./outlines";
import { type PaintStyles, paintLayers, readStyles } from "./paint";
import {
  type LayerData,
  MAX_POINTS,
  type MapArea,
  type MissingRow,
  mapLayers,
  needsCountries,
  placeCandidates,
} from "./points";
import {
  fitView,
  MAX_ZOOM,
  panBy,
  type Size,
  scaleBar,
  toScreen,
  toWorld,
  unproject,
  type View,
  type World,
  worldPixels,
  worldView,
  zoomAt,
} from "./projection";
import { type MapInfo, useMapInfo } from "./source";
import { CircleIndex } from "./spatialIndex";
import { TileLayer, visibleTiles } from "./tiles";
import { useDevicePixelRatio } from "./useDevicePixelRatio";
import { useOutlines } from "./useOutlines";
import "./map.css";
import { Button } from "../../components/Button";

/** Region borders join the outlines from this zoom on; below, they would be a grey mass. */
const REGIONS_FROM_ZOOM = 3;
/** Up to this many single points get their name written next to them. */
const NAMED_POINTS = 24;
/** Rows listed in the "without a place" list; more are a count. */
const MISSING_LISTED = 100;
/** Rows the table view draws; more are counted under it (a table panel shows all of them). */
const TABLE_ROWS = 1000;
/** Places named in a bundle's tooltip, the largest first (board frame 5). */
const BUNDLE_NAMED = 3;
const EMPTY_INDEX: CountryIndex = { countries: [], byCode: new Map() };
/** With map images a map zooms this far past the source's highest zoom (the pictures grow). */
const ZOOM_PAST_TILES = 2;
/** Map images go no closer than this, whatever the source offers. */
const MAX_TILE_VIEW_ZOOM = 20;

type Mode = "map" | "table";

/**
 * The map panel (board XYMapTrend.dc.html, frames 3 to 5 and 8): up to four layers over the
 * outlines that ship with Kalzit. Points come from coordinates, a point value, a geohash or a
 * country code; areas fill countries by their code. When a server administrator set a source of
 * map images (Verwaltung > Karte, board Graph081.dc.html, frame 16), its pictures lie pale under
 * the layers, fetched through this server; without them, or while they fail, the map draws the
 * bundled outlines and a graticule. Every row without a place is counted with its reason, and the
 * table view is the equal way to read the same places.
 */
export function MapPanel({
  frames,
  documents,
  graphs,
  options,
  title,
  revision,
  fieldConfig = EMPTY_FIELD_CONFIG,
}: PanelProps<MapOptions>) {
  const { t, language } = useI18n();
  const [mode, setMode] = useState<Mode>("map");
  const info = useMapInfo();
  const [tilesFailed, setTilesFailed] = useState(false);
  const input = { frames, documents, graphs: graphs?.map((g) => g.graph) };
  const countries = useCountries(needsCountries(options.layers, input));
  const layers = mapLayers(
    input,
    options.layers,
    fieldConfig,
    countries === "failed" ? EMPTY_INDEX : countries,
    options.edges,
  );
  const number = new Intl.NumberFormat(language);
  const total = layers.reduce((sum, l) => sum + l.total, 0);
  const placed = layers.reduce((sum, l) => sum + l.points.length + l.areas.length, 0);
  const waiting = layers.some((l) => l.waiting);

  if (total === 0 && !waiting) {
    return <EmptyPanel reason="noData" />;
  }
  if (placed === 0 && !waiting) {
    // Codes that are all unknown still get their suggestions, above the general hint.
    return (
      <div className="map-panel">
        <CodeHints layers={layers} options={options} />
        <NothingHint
          options={options}
          frames={frames}
          countries={countries === "failed" ? null : countries}
          total={total}
          graph={layers.some((l) => l.kind === "graph")}
        />
      </div>
    );
  }

  // The server says when its source failed lately: the map then draws outlines at once.
  const tilesDown = info.tiles && (!info.available || tilesFailed);
  const tilesOn = info.tiles && !tilesDown;
  const missing = layers.flatMap((l) => l.missing);
  const counts = layers.map((l) => layerStatus(t, number, l)).join(" · ");
  const notes = [
    missing.length > 0
      ? t("map.status.missing", { count: number.format(missingRows(layers)) })
      : null,
    layers.some((l) => l.points.length >= MAX_POINTS)
      ? t("map.status.cut", { max: number.format(MAX_POINTS) })
      : null,
    layers.some(
      (l) => bundleDistance(l.points.length, options.clusterDistance) !== options.clusterDistance,
    )
      ? t("map.status.bundled", { max: number.format(SINGLE_POINTS) })
      : null,
    countries === "failed" ? t("map.status.countriesFailed") : null,
    t(tilesOn ? "map.status.tiles" : "map.status.noTiles"),
  ].filter((note) => note !== null);

  return (
    <div className="map-panel">
      <div className="map-panel__head">
        <p className="map-panel__status" role="status">
          {counts} <span className="map-panel__notes">{notes.join(" · ")}</span>
        </p>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would add a frame and legend to two buttons */}
        <div className="map-panel__switch" role="group" aria-label={t("map.view.label")}>
          {(["map", "table"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className="map-panel__segment"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {t(value === "map" ? "map.view.map" : "map.view.table")}
            </button>
          ))}
        </div>
      </div>
      <CodeHints layers={layers} options={options} />
      <div
        className={
          options.legend.placement === "right"
            ? "map-panel__body map-panel__body--right"
            : "map-panel__body"
        }
      >
        {mode === "map" ? (
          <MapCanvas
            // A new result or another way to fit starts from the fitted view again.
            key={`${options.fit}:${revision ?? ""}`}
            layers={layers}
            options={options}
            fieldConfig={fieldConfig}
            title={title}
            info={info}
            tilesOn={tilesOn}
            tilesDown={tilesDown}
            onTilesFailed={() => setTilesFailed(true)}
          />
        ) : (
          <MapTable layers={layers} fieldConfig={fieldConfig} />
        )}
        {options.legend.mode === "hidden" ? null : (
          <MapLegend layers={layers} fieldConfig={fieldConfig} />
        )}
      </div>
    </div>
  );
}

type Translate = ReturnType<typeof useI18n>["t"];

/** Rows without a place, each once even when several layers read it. */
function missingRows(layers: readonly LayerData[]): number {
  return new Set(layers.flatMap((l) => l.missing.map((m) => m.id))).size;
}

function layerStatus(t: Translate, number: Intl.NumberFormat, layer: LayerData): string {
  if (layer.waiting) {
    return t("map.status.loading");
  }
  if (layer.layer.kind === "areas") {
    return t("map.status.areas", {
      shown: number.format(layer.areas.length),
      total: number.format(layer.areas.length + layer.unknownCodes.length),
    });
  }
  const shown = layer.total - layer.missing.length;
  return t(layer.kind === "graph" ? "map.status.nodes" : "map.status.rows", {
    shown: number.format(shown),
    total: number.format(layer.total),
  });
}

/** The country areas while a layer looks codes up: loading (null), loaded, or failed. */
function useCountries(wanted: boolean): CountryIndex | null | "failed" {
  const [index, setIndex] = useState<CountryIndex | null | "failed">(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    loadCountries().then(
      (loaded) => {
        if (current) setIndex(loaded);
      },
      () => {
        if (current) setIndex("failed");
      },
    );
    return () => {
      current = false;
    };
  }, [wanted]);
  return wanted ? index : EMPTY_INDEX;
}

/** A value of a layer as the field options format it (unit, decimals). */
function formatValue(value: number | null, config: FieldConfig, language: string): string {
  return value === null
    ? ""
    : displayText(displayValue(value, "number", config.defaults, language));
}

/**
 * What the panel shows when no row has a place (board frame 8, "Nichts für die Karte"): the
 * sentence, and in the panel editor one button per way the data offers to place them.
 */
function NothingHint({
  options,
  frames,
  countries,
  total,
  graph,
}: {
  options: MapOptions;
  frames: PanelProps<MapOptions>["frames"];
  countries: CountryIndex | null;
  total: number;
  graph: boolean;
}) {
  const { t, language } = useI18n();
  const host = usePanelHost();
  const number = new Intl.NumberFormat(language);
  const found = placeCandidates(frames, countries);
  const first = options.layers[0];
  const setFirst = (patch: Partial<MapLayer>) => {
    if (first === undefined) return;
    host.editOptions?.({
      ...options,
      layers: [{ ...first, ...patch }, ...options.layers.slice(1)],
    });
  };
  const actions: { label: string; run: () => void }[] = [];
  if (found.coords !== null) {
    const { lat, lon } = found.coords;
    actions.push({
      label: t("map.fix.coords", { lat, lon }),
      run: () => setFirst({ place: "coords", latField: lat, lonField: lon, pointField: "" }),
    });
  }
  if (found.geohash !== null) {
    const field = found.geohash;
    actions.push({
      label: t("map.fix.geohash", { field }),
      run: () => setFirst({ kind: "points", place: "geohash", geohashField: field }),
    });
  }
  if (found.code !== null) {
    const field = found.code;
    actions.push({
      label: t("map.fix.code", { field }),
      run: () => setFirst({ place: "lookup", keyField: field }),
    });
  }
  return (
    <div className="panel-empty map-hint" role="note">
      <div>
        <p className="map-hint__title">{t("map.nothing.title")}</p>
        <p>
          {t(graph ? "map.nothing.nodes" : "map.nothing.rows", { total: number.format(total) })}
        </p>
        {host.editOptions !== undefined && actions.length > 0 ? (
          <div className="map-hint__actions">
            {actions.map((action, i) => (
              <Button
                key={action.label}
                variant={i === 0 ? "secondary" : "ghost"}
                size="small"
                onClick={action.run}
              >
                {action.label}
              </Button>
            ))}
          </div>
        ) : host.editQuery === undefined ? (
          <p className="map-hint__more">{t("map.nothing.editor")}</p>
        ) : (
          <Button size="small" onClick={host.editQuery}>
            {t("map.nothing.choose")}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Codes no country has (board frame 5, "Nachschlagen"): named with the country they probably
 * mean; in the panel editor a click adds the pair to the layer, where it shows and can go again.
 */
function CodeHints({ layers, options }: { layers: readonly LayerData[]; options: MapOptions }) {
  const { t, language } = useI18n();
  const host = usePanelHost();
  const number = new Intl.NumberFormat(language);
  const unknown = layers.flatMap((l) => l.unknownCodes.map((code) => ({ layer: l, code })));
  if (unknown.length === 0) {
    return null;
  }
  const suggested = unknown.filter((u) => u.code.suggestion !== null);
  // A layer keeps at most MAX_ALIASES pairs: the button adds what still fits and says so.
  const fitting = options.layers.map((layer, index) =>
    suggested
      .filter((u) => u.layer.index === index)
      .slice(0, Math.max(0, MAX_ALIASES - Object.keys(layer.aliases).length)),
  );
  const addable = fitting.flat();
  const addAll = () => {
    host.editOptions?.({
      ...options,
      layers: options.layers.map((layer, index) => {
        const pairs = fitting[index] ?? [];
        if (pairs.length === 0) return layer;
        const aliases = { ...layer.aliases };
        for (const { code } of pairs) {
          if (code.suggestion !== null) aliases[code.key] = code.suggestion.alpha2;
        }
        return { ...layer, aliases };
      }),
    });
  };
  const shown = unknown.slice(0, 3);
  return (
    <div className="map-hint map-hint--compact" role="note">
      <p className="map-hint__title">
        {t("map.codes.title", { count: number.format(unknown.length) })}
      </p>
      <ul className="map-hint__list">
        {shown.map(({ layer, code }) => (
          <li key={`${layer.index}:${code.key}`}>
            {code.suggestion === null
              ? t("map.codes.unknown", { key: code.key })
              : t("map.codes.suggest", {
                  key: code.key,
                  code: code.suggestion.alpha2,
                  name: countryName(code.suggestion.alpha2, language),
                })}
          </li>
        ))}
        {unknown.length > shown.length ? (
          <li>{t("map.codes.more", { count: number.format(unknown.length - shown.length) })}</li>
        ) : null}
      </ul>
      {host.editOptions !== undefined && addable.length > 0 ? (
        <div className="map-hint__actions">
          <Button size="small" onClick={addAll}>
            {addable.length === 1 && addable[0]?.code.suggestion
              ? t("map.codes.addOne", {
                  key: addable[0].code.key,
                  code: addable[0].code.suggestion.alpha2,
                })
              : t("map.codes.addAll", { count: number.format(addable.length) })}
          </Button>
        </div>
      ) : null}
      {host.editOptions !== undefined && addable.length < suggested.length ? (
        <p className="map-hint__more">
          {t("map.codes.full", {
            count: number.format(suggested.length - addable.length),
            max: number.format(MAX_ALIASES),
          })}
        </p>
      ) : null}
    </div>
  );
}

function legendName(t: Translate, layer: LayerData): string {
  const kind = t(layer.layer.kind === "areas" ? "map.layer.areas" : "map.layer.points");
  return layer.valueName === ""
    ? kind
    : t(layer.layer.kind === "areas" ? "map.legend.areasBy" : "map.legend.pointsBy", {
        layer: kind,
        field: layer.valueName,
      });
}

/** One entry per layer: its colour, its scale from smallest to largest, or its threshold steps. */
function MapLegend({
  layers,
  fieldConfig,
}: {
  layers: readonly LayerData[];
  fieldConfig: FieldConfig;
}) {
  const { dateLocale, t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const entries = layers.flatMap((layer) => {
    if (layer.kind === "graph") {
      return layer.labels.map(({ label, tone, count }) => (
        <li key={`${layer.index}:${label}`} className="map-legend__item">
          <span className={`map-legend__swatch ${toneClass(tone)}`} aria-hidden="true" />
          <span>{label === "" ? t("map.legend.unlabelled") : label}</span>
          <span className="map-legend__count">{number.format(count)}</span>
        </li>
      ));
    }
    const name = legendName(t, layer);
    const { color } = layer.layer;
    if (color === "thresholds") {
      const steps = (fieldConfig.defaults.thresholds ?? DEFAULT_THRESHOLDS).steps;
      return [
        <li key={layer.index} className="map-legend__item">
          <span>{name}</span>
          {steps.map((step, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps keep their order
            <span key={i} className="map-legend__step">
              <span
                className={`map-legend__swatch ${toneClass({ tone: step.tone })}`}
                aria-hidden="true"
              />
              {step.value === null
                ? t("map.legend.base")
                : t("map.legend.from", { value: number.format(step.value) })}
            </span>
          ))}
        </li>,
      ];
    }
    if (color === "scale" && layer.range !== null) {
      return [
        <li key={layer.index} className="map-legend__item">
          <span>{name}</span>
          <span className="map-legend__value">
            {formatValue(layer.range.min, fieldConfig, dateLocale)}
          </span>
          <span className="map-legend__scale" aria-hidden="true">
            {Array.from({ length: HEAT_STEPS }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the steps of the scale
              <span key={i} className={`map-legend__swatch heat-${i + 1}`} />
            ))}
          </span>
          <span className="map-legend__value">
            {formatValue(layer.range.max, fieldConfig, dateLocale)}
          </span>
        </li>,
      ];
    }
    // One layer in one colour has nothing to tell apart.
    if (layers.length < 2 && layer.valueName === "") {
      return [];
    }
    return [
      <li key={layer.index} className="map-legend__item">
        <span
          className={`map-legend__swatch ${toneClass((layer.index % 8) + 1)}`}
          aria-hidden="true"
        />
        <span>{name}</span>
      </li>,
    ];
  });
  if (entries.length === 0) {
    return null;
  }
  return (
    <ul className="map-legend" aria-label={t("map.legend")}>
      {entries}
    </ul>
  );
}

const REASONS: Record<MissingRow["reason"], Parameters<Translate>[0]> = {
  noPlace: "map.missing.noPlace",
  latRange: "map.missing.latRange",
  lonRange: "map.missing.lonRange",
  geohash: "map.missing.geohash",
  code: "map.missing.code",
};

/** The same places as a table: the equal alternative to the drawing, with the rows that are missing. */
function MapTable({
  layers,
  fieldConfig,
}: {
  layers: readonly LayerData[];
  fieldConfig: FieldConfig;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const several = layers.length > 1;
  const rows = tableRows(layers, fieldConfig, t, language);
  return (
    <div className="map-table">
      <table className="map-table__table">
        <thead>
          <tr>
            {several ? <th scope="col">{t("map.table.layer")}</th> : null}
            <th scope="col">{t("map.table.name")}</th>
            <th scope="col" className="map-table__number">
              {t("map.table.latitude")}
            </th>
            <th scope="col" className="map-table__number">
              {t("map.table.longitude")}
            </th>
            <th scope="col" className="map-table__number">
              {t("map.table.value")}
            </th>
          </tr>
        </thead>
        <tbody>{rows.slice(0, TABLE_ROWS)}</tbody>
      </table>
      {rows.length > TABLE_ROWS ? (
        <p className="map-table__cut" role="status">
          {t("map.table.cut", {
            shown: number.format(TABLE_ROWS),
            total: number.format(rows.length),
          })}
        </p>
      ) : null}
    </div>
  );
}

/** Every row of the table view: placed points and areas, then the rows without a place. */
function tableRows(
  layers: readonly LayerData[],
  fieldConfig: FieldConfig,
  t: Translate,
  language: string,
) {
  const degrees = new Intl.NumberFormat(language, { maximumFractionDigits: 5 });
  const several = layers.length > 1;
  const layerName = (layer: LayerData) =>
    t(layer.layer.kind === "areas" ? "map.layer.areasN" : "map.layer.pointsN", {
      n: String(layer.index + 1),
    });
  return layers.flatMap((layer) => [
    ...layer.points.map((point) => (
      <tr key={`${layer.index}:${point.id}`}>
        {several ? <td>{layerName(layer)}</td> : null}
        <th scope="row">{point.name}</th>
        <td className="map-table__number">{degrees.format(point.lat)}</td>
        <td className="map-table__number">{degrees.format(point.lon)}</td>
        <td className="map-table__number">{formatValue(point.value, fieldConfig, language)}</td>
      </tr>
    )),
    ...layer.areas.map((area) => (
      <tr key={`${layer.index}:${area.id}`}>
        {several ? <td>{layerName(layer)}</td> : null}
        <th scope="row">
          {countryName(area.country.alpha2, language)} ({area.key})
        </th>
        <td className="map-table__number">{degrees.format(area.country.lat)}</td>
        <td className="map-table__number">{degrees.format(area.country.lon)}</td>
        <td className="map-table__number">{formatValue(area.value, fieldConfig, language)}</td>
      </tr>
    )),
    ...layer.missing.map((row) => (
      <tr key={`${layer.index}:${row.id}`}>
        {several ? <td>{layerName(layer)}</td> : null}
        <th scope="row">{row.name}</th>
        <td className="map-table__none" colSpan={3}>
          {t(REASONS[row.reason], { value: row.detail })}
        </td>
      </tr>
    )),
  ]);
}

/** Degrees between two lines of the graticule at a zoom. */
function graticuleStep(zoom: number): number {
  if (zoom < 2) return 30;
  if (zoom < 4) return 10;
  if (zoom < 6) return 5;
  if (zoom < 8) return 1;
  return 0.5;
}

function Graticule({ view, size }: { view: View; size: Size }) {
  const step = graticuleStep(view.zoom);
  const topLeft = unproject(toWorld({ x: 0, y: 0 }, view, size));
  const bottomRight = unproject(toWorld({ x: size.width, y: size.height }, view, size));
  const lines: { key: string; x1: number; y1: number; x2: number; y2: number }[] = [];
  const from = (value: number) => Math.ceil(value / step) * step;
  for (
    let lon = from(Math.max(-180, topLeft.lon));
    lon <= Math.min(180, bottomRight.lon);
    lon += step
  ) {
    const x = toScreen({ x: (lon + 180) / 360, y: 0 }, view, size).x;
    lines.push({ key: `v${lon}`, x1: x, y1: 0, x2: x, y2: size.height });
  }
  for (
    let lat = from(Math.max(-80, bottomRight.lat));
    lat <= Math.min(80, topLeft.lat);
    lat += step
  ) {
    const sin = Math.sin((lat * Math.PI) / 180);
    const y = toScreen(
      { x: 0, y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI) },
      view,
      size,
    ).y;
    lines.push({ key: `h${lat}`, x1: 0, y1: y, x2: size.width, y2: y });
  }
  return (
    <g className="map__graticule">
      {lines.map(({ key, ...line }) => (
        <line key={key} {...line} />
      ))}
    </g>
  );
}

function scaleText(metres: number, language: string): string {
  const [value, unit] = metres >= 1000 ? [metres / 1000, "kilometer"] : [metres, "meter"];
  return new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "short" }).format(
    value,
  );
}

/** One thing the keyboard and the tooltip read: a point, a bundle or an area, west to east. */
type Mark =
  | { kind: "cluster"; layer: LayerData; cluster: WorldCluster; x: number; y: number }
  | { kind: "area"; layer: LayerData; area: MapArea; x: number };
type ClusterMark = Extract<Mark, { kind: "cluster" }>;

/** Marks this far off the panel are left out of the keyboard's list. */
const MARK_MARGIN = 40;

/** Pixels the outline of a dot (map.css, --border-width-strong) adds for the pointer. */
const DOT_OUTLINE = 1;
const indexes = new WeakMap<ClusterLevel, CircleIndex<WorldCluster>>();

/** The hit index of a layer's bundles at their zoom, built on the first lookup. */
function indexFor(level: ClusterLevel): CircleIndex<WorldCluster> {
  let index = indexes.get(level);
  if (index === undefined) {
    index = new CircleIndex(level.clusters, worldPixels(level.zoom), DOT_OUTLINE);
    indexes.set(level, index);
  }
  return index;
}

/** What the readout shows for a mark, worked out when it is read (only the active mark is). */
function markItem(
  mark: Mark,
  t: Translate,
  language: string,
  number: Intl.NumberFormat,
  value: (v: number | null) => string,
): ReadoutItem {
  return {
    get label() {
      if (mark.kind === "area") {
        return `${countryName(mark.area.country.alpha2, language)} (${mark.area.key})`;
      }
      const points = mark.cluster.points;
      return points.length === 1
        ? (points[0]?.name ?? "")
        : t("map.cluster.label", { count: number.format(points.length) });
    },
    get rows(): ReadoutRow[] {
      const valueName = mark.layer.valueName;
      if (mark.kind === "area") {
        return mark.area.value === null
          ? []
          : [
              {
                name: valueName,
                value: value(mark.area.value),
                colorClass: toneClass(mark.area.tone),
              },
            ];
      }
      const points = mark.cluster.points;
      const [first] = points;
      if (points.length === 1 && first !== undefined) {
        return first.value === null
          ? []
          : [{ name: valueName, value: value(first.value), colorClass: toneClass(first.tone) }];
      }
      // A bundle: the sum and its largest places.
      const valued = points.filter((p) => p.value !== null);
      const rows: ReadoutRow[] = [];
      if (valued.length > 0) {
        rows.push({
          name: t("map.cluster.sum", { field: valueName }),
          value: value(valued.reduce((sum, p) => sum + (p.value ?? 0), 0)),
        });
      }
      const largest = [...(valued.length > 0 ? valued : points)]
        .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
        .slice(0, BUNDLE_NAMED);
      for (const point of largest) {
        rows.push({ name: point.name, value: value(point.value) });
      }
      return rows;
    },
  };
}

/**
 * The hovered or keyboard-chosen point or bundle, drawn again above the canvas with its ring and
 * its name in bold: a hover changes only this, never the canvas.
 */
function ActiveMark({ mark, number }: { mark: ClusterMark; number: Intl.NumberFormat }) {
  const { cluster, x, y } = mark;
  const count = cluster.points.length;
  const single = count === 1;
  return (
    <g
      className={["map__mark", cluster.tone, single ? "" : "map__mark--bundle", "map__mark--active"]
        .filter(Boolean)
        .join(" ")}
      transform={`translate(${x} ${y})`}
    >
      <circle className="map__ring" r={cluster.radius + 4} />
      <circle className="map__dot" r={cluster.radius} />
      {single ? (
        <text className="map__name" x={cluster.radius + 4} dy="0.35em">
          {cluster.points[0]?.name}
        </text>
      ) : (
        <text className="map__count" dy="0.35em">
          {number.format(count)}
        </text>
      )}
    </g>
  );
}

function MapCanvas({
  layers,
  options,
  fieldConfig,
  title,
  info,
  tilesOn,
  tilesDown,
  onTilesFailed,
}: {
  layers: readonly LayerData[];
  options: MapOptions;
  fieldConfig: FieldConfig;
  title: string;
  info: MapInfo;
  /** Map images lie under the layers. */
  tilesOn: boolean;
  /** The server has map images, but they do not load now: outlines and a short note. */
  tilesDown: boolean;
  onTilesFailed: () => void;
}) {
  const { dateLocale, t, language } = useI18n();
  const maxZoom = tilesOn
    ? Math.max(MAX_ZOOM, Math.min(MAX_TILE_VIEW_ZOOM, info.maxZoom + ZOOM_PAST_TILES))
    : MAX_ZOOM;
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<SVGSVGElement>(null);
  const size = useElementSize(boxRef);
  const themeVersion = useThemeVersion();
  // Read here so that a change of the ratio alone (the window moved to another screen, the
  // browser's zoom) renders the panel and draws the canvas again.
  const ratio = useDevicePixelRatio();
  const [moved, setMoved] = useState<View | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  // A press on a bundle: it opens on release over the same bundle.
  const pressed = useRef<WorldCluster | null>(null);
  // The mark the pointer is over and its place in the list: a hover reports only changes.
  const hovered = useRef<{ mark: object | null; index: number | null }>({
    mark: null,
    index: null,
  });
  // What the canvas shows now, so a render that changes none of it (a hover) leaves it alone.
  const painted = useRef<{ key: unknown[]; styles: PaintStyles | null; stylesKey: string }>({
    key: [],
    styles: null,
    stylesKey: "",
  });
  const panPending = useRef({ dx: 0, dy: 0, frame: 0 });
  useEffect(() => () => cancelAnimationFrame(panPending.current.frame), []);
  const number = new Intl.NumberFormat(language);
  const everything: World[] = layers.flatMap((l) => [
    ...l.points.map((p) => p.world),
    ...l.areas.map((a) => a.country.world),
  ]);
  const fitted = options.fit === "world" ? worldView(size) : fitView(everything, size);
  const view = moved ?? fitted;
  const setView = (next: View) => setMoved(next);
  // The view the next frame of a drag starts from.
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  });

  // Map images show land and water themselves; the outlines are the way without them.
  const showOutlines = !tilesOn && options.outlines !== "none";
  const outlines = useOutlines(
    showOutlines,
    options.outlines === "regions" && view.zoom >= REGIONS_FROM_ZOOM,
  );

  // The wheel zooms around the pointer. Registered by hand: React's wheel listener is passive
  // and could not keep the page from scrolling along.
  const wheel = useRef<(event: WheelEvent) => void>(() => undefined);
  useEffect(() => {
    wheel.current = (event) => {
      const box = boxRef.current?.getBoundingClientRect();
      if (box === undefined) return;
      event.preventDefault();
      const anchor = { x: event.clientX - box.left, y: event.clientY - box.top };
      setMoved(zoomAt(view, size, anchor, -event.deltaY / 240, maxZoom));
    };
  });
  useEffect(() => {
    const element = boxRef.current;
    if (element === null) return;
    const listener = (event: WheelEvent) => wheel.current(event);
    element.addEventListener("wheel", listener, { passive: false });
    return () => element.removeEventListener("wheel", listener);
  }, []);

  // Front layers are drawn last; the first layer of the list lies on top. The bundles of a layer
  // are worked out once per zoom (levelFor): moving the map only places them again.
  const back = [...layers].reverse();
  const levels = back.map((layer) => ({
    layer,
    level: levelFor(layer, view.zoom, bundleDistance(layer.points.length, options.clusterDistance)),
  }));
  const scale = worldPixels(view.zoom);
  const ox = size.width / 2 - view.center.x * scale;
  const oy = size.height / 2 - view.center.y * scale;
  // The marks on the panel, west to east: each layer keeps its bundles in that order already.
  const sources: Mark[][] = levels.map(({ layer, level }) => {
    const list: Mark[] = [];
    for (const i of level.westToEast) {
      const cluster = level.clusters[i] as WorldCluster;
      const x = cluster.wx * scale + ox;
      const y = cluster.wy * scale + oy;
      if (
        x >= -MARK_MARGIN &&
        y >= -MARK_MARGIN &&
        x <= size.width + MARK_MARGIN &&
        y <= size.height + MARK_MARGIN
      ) {
        list.push({ kind: "cluster", layer, cluster, x, y });
      }
    }
    return list;
  });
  sources.push(
    layers.flatMap((layer) =>
      layer.areas.map((area) => ({
        kind: "area" as const,
        layer,
        area,
        x: area.country.world.x * scale + ox,
      })),
    ),
  );
  const filled = sources.filter((list) => list.length > 0);
  const marks: Mark[] =
    filled.length === 1 ? (filled[0] as Mark[]) : filled.flat().sort((a, b) => a.x - b.x);
  const clusterMarks = marks.filter((mark): mark is ClusterMark => mark.kind === "cluster");
  const singles = clusterMarks.filter((mark) => mark.cluster.points.length === 1);
  const value = (v: number | null) => formatValue(v, fieldConfig, dateLocale);
  const items: ReadoutItem[] = marks.map((mark) => markItem(mark, t, language, number, value));
  const indexOf = new Map<object, number>(
    marks.map((mark, i) => [mark.kind === "area" ? mark.area : mark.cluster, i]),
  );
  // The probe always holds the plain tone: bundles of mixed tones and the fallback use it.
  const tones = [...new Set(["", ...levels.flatMap(({ level }) => level.tones)])];

  // The canvas draws again when the bundles, the view, the size or the theme change, never for a
  // hover: the hovered mark lies on the overlay above it.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const probe = probeRef.current;
    if (canvas === null || probe === null) return;
    const key = [
      ...levels.map(({ level }) => level),
      view.center.x,
      view.center.y,
      view.zoom,
      size.width,
      size.height,
      ratio,
      themeVersion,
    ];
    const last = painted.current;
    if (key.length === last.key.length && key.every((part, i) => part === last.key[i])) return;
    const stylesKey = `${themeVersion}:${tones.join(" ")}`;
    if (last.styles === null || last.stylesKey !== stylesKey) {
      last.styles = readStyles(probe);
      last.stylesKey = stylesKey;
    }
    last.key = key;
    const width = Math.round(size.width * ratio);
    const height = Math.round(size.height * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext("2d");
    if (context === null) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const counts = new Map<number, string>();
    paintLayers(
      context,
      levels.map(({ level }) => ({ level })),
      view,
      size,
      last.styles,
      (count) => {
        let text = counts.get(count);
        if (text === undefined) {
          text = number.format(count);
          counts.set(count, text);
        }
        return text;
      },
    );
  });

  /** The mark under a point of the panel: a circle of the front layer first, then an area. */
  function markAt(x: number, y: number, target: EventTarget | null): object | null {
    const wx = view.center.x + (x - size.width / 2) / scale;
    const wy = view.center.y + (y - size.height / 2) / scale;
    for (let i = levels.length - 1; i >= 0; i--) {
      const level = (levels[i] as (typeof levels)[number]).level;
      const hit = indexFor(level).hit(wx, wy);
      if (hit >= 0) return level.clusters[hit] as WorldCluster;
    }
    const area = target instanceof Element ? target.closest("[data-mark]") : null;
    const mark = area === null ? undefined : marks[Number(area.getAttribute("data-mark"))];
    return mark?.kind === "area" ? mark.area : null;
  }

  /** A bundle under the pointer, which a click opens. */
  function bundleOf(mark: object | null): WorldCluster | null {
    return mark !== null && "wx" in mark && (mark as WorldCluster).points.length > 1
      ? (mark as WorldCluster)
      : null;
  }

  const centre = { x: size.width / 2, y: size.height / 2 };
  const zoom = (delta: number) => setView(zoomAt(view, size, centre, delta, maxZoom));
  const showAll = () => setMoved(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKey(event)) return;
    if (matchesShortcut("map.zoomIn", event)) {
      zoom(1);
    } else if (matchesShortcut("map.zoomOut", event)) {
      zoom(-1);
    } else if (matchesShortcut("map.zoomReset", event)) {
      showAll();
    } else {
      return;
    }
    event.preventDefault();
  }

  const origin = toScreen({ x: 0, y: 0 }, view, size);
  const outlineTransform = `translate(${origin.x} ${origin.y}) scale(${scale / OUTLINE_UNITS})`;
  const tiles = tilesOn ? visibleTiles(origin, scale, size, info.maxZoom) : [];
  const bar = scaleBar(view);
  const missing = layers.flatMap((l) => l.missing.map((row) => ({ ...row, layer: l.index })));
  const missingTitle = t(
    layers.some((l) => l.kind === "graph") ? "map.missing.titleNodes" : "map.missing.title",
    { count: number.format(missingRows(layers)) },
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: plus, minus and 0 bubble up from the focused map inside (the Readout)
    <div className="map" onKeyDown={onKeyDown}>
      <Readout
        title={t("map.canvas.label", { title })}
        items={items}
        tooltip={options.tooltip.mode}
        className="map__stage"
      >
        {(active, hover) => {
          const activeMark = active === null ? undefined : marks[active];
          // Reports the mark under the pointer to the readout when it changes.
          const hoverAt = (event: ReactPointerEvent<HTMLDivElement>): object | null => {
            const box = event.currentTarget.getBoundingClientRect();
            const mark = markAt(event.clientX - box.left, event.clientY - box.top, event.target);
            const index = mark === null ? null : (indexOf.get(mark) ?? null);
            const over =
              mark === null || !("wx" in mark) ? "" : bundleOf(mark) === null ? "mark" : "bundle";
            if ((event.currentTarget.dataset.over ?? "") !== over) {
              event.currentTarget.dataset.over = over;
            }
            const last = hovered.current;
            if (last.mark !== mark || last.index !== index) {
              hovered.current = { mark, index };
              hover(index);
            }
            return mark;
          };
          const leave = () => {
            hovered.current = { mark: null, index: null };
            hover(null);
          };
          return (
            <div
              ref={boxRef}
              className="map__box"
              onPointerDown={(event) => {
                // A press that ended outside the panel never got its release: it opens nothing.
                pressed.current = null;
                if (event.button !== 0) return;
                const bundle = bundleOf(hoverAt(event));
                if (bundle !== null) {
                  // A bundle opens by zooming into it; pressing it does not move the map.
                  pressed.current = bundle;
                  return;
                }
                drag.current = { x: event.clientX, y: event.clientY, moved: false };
                event.currentTarget.setPointerCapture?.(event.pointerId);
              }}
              onPointerMove={(event) => {
                const from = drag.current;
                if (from === null) {
                  hoverAt(event);
                  return;
                }
                const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
                if (!from.moved && Math.hypot(dx, dy) < 3) return;
                if (!from.moved && hovered.current.mark !== null) leave();
                drag.current = { x: event.clientX, y: event.clientY, moved: true };
                // The map redraws at most once per frame, however often the pointer reports.
                const pending = panPending.current;
                pending.dx += dx;
                pending.dy += dy;
                if (pending.frame === 0) {
                  pending.frame = requestAnimationFrame(() => {
                    const { dx: x, dy: y } = panPending.current;
                    panPending.current = { dx: 0, dy: 0, frame: 0 };
                    setMoved(panBy(viewRef.current, x, y, maxZoom));
                  });
                }
              }}
              onPointerUp={(event) => {
                const bundle = pressed.current;
                pressed.current = null;
                if (bundle !== null && bundleOf(hoverAt(event)) === bundle) {
                  const at = { x: bundle.wx * scale + ox, y: bundle.wy * scale + oy };
                  setView(zoomAt(view, size, at, 2, maxZoom));
                }
                if (drag.current !== null) {
                  drag.current = null;
                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                }
              }}
              onPointerCancel={() => {
                drag.current = null;
                pressed.current = null;
              }}
              onPointerLeave={() => {
                pressed.current = null;
                if (drag.current === null) leave();
              }}
            >
              <svg
                className="map__svg"
                width={size.width}
                height={size.height}
                viewBox={`0 0 ${size.width} ${size.height}`}
                aria-hidden="true"
              >
                {tiles.length > 0 ? (
                  <TileLayer
                    tiles={tiles}
                    width={size.width}
                    height={size.height}
                    onFailed={onTilesFailed}
                  />
                ) : null}
                {outlines.world === null ? null : (
                  <g transform={outlineTransform} data-testid="map-outlines">
                    <path className="map__land" d={outlines.world.land} />
                    <path className="map__lake" d={outlines.world.lake} />
                  </g>
                )}
                {tilesOn ? null : <Graticule view={view} size={size} />}
                {back.map((layer) =>
                  layer.areas.length === 0 ? null : (
                    <g
                      key={`areas-${layer.index}`}
                      transform={outlineTransform}
                      className="map__areas"
                      data-testid="map-areas"
                    >
                      {layer.areas.map((area) => (
                        <path
                          key={area.id}
                          className={[
                            "map__area",
                            toneClass(area.tone),
                            area.value === null ? "map__area--empty" : "",
                            activeMark?.kind === "area" && activeMark.area === area
                              ? "map__area--active"
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          d={area.country.path}
                          data-mark={indexOf.get(area)}
                        />
                      ))}
                    </g>
                  ),
                )}
                {outlines.world === null ? null : (
                  <g transform={outlineTransform} className="map__borders">
                    {outlines.regions === null ? null : (
                      <path className="map__region" d={outlines.regions.region} />
                    )}
                    <path className="map__country" d={outlines.world.country} />
                  </g>
                )}
              </svg>
              <canvas
                ref={canvasRef}
                className="map__points"
                data-testid="map-points"
                data-marks={clusterMarks.length}
              />
              <svg
                className="map__svg map__overlay"
                width={size.width}
                height={size.height}
                viewBox={`0 0 ${size.width} ${size.height}`}
                aria-hidden="true"
              >
                {singles.length <= NAMED_POINTS
                  ? singles.map(({ cluster, x, y }) =>
                      activeMark?.kind === "cluster" && activeMark.cluster === cluster ? null : (
                        <g
                          key={cluster.id}
                          className="map__mark"
                          transform={`translate(${x} ${y})`}
                        >
                          <text className="map__name" x={cluster.radius + 4} dy="0.35em">
                            {cluster.points[0]?.name}
                          </text>
                        </g>
                      ),
                    )
                  : null}
                {activeMark?.kind === "cluster" ? (
                  <ActiveMark mark={activeMark} number={number} />
                ) : null}
              </svg>
              <svg className="map__probe" aria-hidden="true" ref={probeRef}>
                {tones.map((tone) => (
                  <g key={tone} className={`map__mark ${tone}`} data-tone={tone}>
                    <circle className="map__dot" r={1} />
                    <text className="map__count">0</text>
                  </g>
                ))}
                <line className="map__edge" />
              </svg>
            </div>
          );
        }}
      </Readout>
      <div className="map__tools">
        <Button
          variant="ghost"
          size="small"
          aria-label={t("map.tools.zoomIn")}
          title={t("map.tools.zoomIn")}
          {...shortcutProps("map.zoomIn")}
          onClick={() => zoom(1)}
        >
          <Icon name="plus" />
        </Button>
        <Button
          variant="ghost"
          size="small"
          aria-label={t("map.tools.zoomOut")}
          title={t("map.tools.zoomOut")}
          {...shortcutProps("map.zoomOut")}
          onClick={() => zoom(-1)}
        >
          <Icon name="minus" />
        </Button>
        <Button
          variant="ghost"
          size="small"
          aria-label={t("map.tools.fit")}
          title={t("map.tools.fit")}
          {...shortcutProps("map.zoomReset")}
          onClick={showAll}
        >
          <Icon name="expand" />
        </Button>
      </div>
      <div className="map__scale" aria-hidden="true">
        <span className="map__scale-bar" ref={barWidth(bar.pixels)} />
        {scaleText(bar.metres, language)}
      </div>
      <div className="map__corner">
        {missing.length === 0 ? null : (
          <button
            type="button"
            className="map__missing"
            aria-expanded={listOpen}
            aria-controls={listId}
            onClick={() => setListOpen((open) => !open)}
          >
            {t("map.missing.strip", { count: number.format(missingRows(layers)) })}
          </button>
        )}
        {tilesOn ? (
          <Attribution text={info.attribution} short={t("map.tiles.short")} />
        ) : showOutlines ? (
          <Attribution text={t("map.outlines.note")} short={t("map.outlines.short")} />
        ) : null}
      </div>
      {tilesDown ? (
        <p className="map__notice" role="status">
          <Icon name="alert" />
          <span>
            <b>{t("map.tiles.failedTitle")}</b> {t("map.tiles.failedText")}
          </span>
        </p>
      ) : null}
      {listOpen && missing.length > 0 ? (
        <section id={listId} className="map__missing-list" aria-label={missingTitle}>
          <div className="map__missing-head">
            <p className="map__missing-title">{missingTitle}</p>
            <Button
              variant="ghost"
              size="small"
              aria-label={t("map.missing.close")}
              title={t("map.missing.close")}
              onClick={() => setListOpen(false)}
            >
              <Icon name="close" />
            </Button>
          </div>
          <ul>
            {missing.slice(0, MISSING_LISTED).map((row) => (
              <li key={`${row.layer}:${row.id}`}>
                <span className="map__missing-name">{row.name}</span>{" "}
                <span className="map__missing-reason">
                  {t(REASONS[row.reason], { value: row.detail })}
                </span>
              </li>
            ))}
          </ul>
          {missing.length > MISSING_LISTED ? (
            <p className="map__missing-more">
              {t("map.missing.more", { count: number.format(missing.length - MISSING_LISTED) })}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/**
 * The attribution in the corner. Narrow panels show only a short word that carries the whole text as
 * its title, so the drawing keeps its room; screen readers always get the text.
 */
function Attribution({ text, short }: { text: string; short: string }) {
  return (
    <p className="map__attribution" title={text}>
      <span className="map__attribution-text">{text}</span>
      <span className="map__attribution-short" aria-hidden="true">
        {short}
      </span>
    </p>
  );
}

/** Sets the scale bar's length, a number from the data, as a custom property (styleVars). */
function barWidth(pixels: number) {
  return (element: HTMLSpanElement | null) => {
    element?.style.setProperty("--map-scale", `${Math.round(pixels)}px`);
  };
}
