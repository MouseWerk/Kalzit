import { useId, useMemo, useState } from "react";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { propertyText } from "../adapter";
import { targetName } from "../filters/describe";
import type { CatalogEntry } from "../filters/evaluate";
import {
  EPOCH_FORMATS,
  MAX_TIME_FORMAT_CHARS,
  readTimeAs,
  TEXT_FORMATS,
  validTimeFormat,
} from "../filters/timeFormat";
import type { GraphModel } from "../model";
import type { TimeSource } from "./model";
import "../filters/filters.css";
import "./timebar.css";
import { scopeOf, timeSeries } from "./series";

/** The choice of the format list that opens the field for a pattern of one's own. */
const OWN = "own";

/** A format as the person reads it: a count since 1970 by name, a pattern as it is. */
export function formatName(t: Translate, format: string): string {
  return format === "unixSeconds" || format === "unixMillis"
    ? t(`graphCanvas.time.format.${format}`)
    : format;
}

/** The entries a format can read: numbers and text, no special properties. */
function readableEntries(catalog: readonly CatalogEntry[]): CatalogEntry[] {
  return catalog.filter(
    (e) => (e.kind === "number" || e.kind === "text") && !e.property.startsWith("@"),
  );
}

const targetKey = (e: CatalogEntry) => e.key.slice(0, e.key.lastIndexOf("|"));

/** The raw values of a property in its target, first ones first. */
function rawValues(model: GraphModel, entry: CatalogEntry, limit: number): unknown[] {
  const out: unknown[] = [];
  for (const index of scopeOf(model, entry)) {
    const element = entry.target.kind === "node" ? model.nodes[index] : model.edges[index];
    const value = element?.properties[entry.property];
    if (value === null || value === undefined || value === "") continue;
    out.push(...(Array.isArray(value) ? value : [value]));
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** The format that reads most of a property's first values, as a first guess. */
function guessFormat(model: GraphModel, entry: CatalogEntry): string {
  return bestFormat(model, entry).format;
}

/** The format that reads most of a property's first values, and how many it reads. */
function bestFormat(model: GraphModel, entry: CatalogEntry): { format: string; read: number } {
  const sample = rawValues(model, entry, 20);
  const candidates: string[] =
    entry.kind === "number" ? [...EPOCH_FORMATS] : [...TEXT_FORMATS, ...EPOCH_FORMATS];
  let best = candidates[0] as string;
  let most = -1;
  for (const format of candidates) {
    // Counts since 1970 in seconds stay below 10^11 until the year 5138; milliseconds above.
    const read = sample.filter((value) => {
      const at = readTimeAs(value, format);
      if (at === null) return false;
      return format !== "unixSeconds" || Math.abs(at) < 1e14;
    }).length;
    if (read > most) {
      best = format;
      most = read;
    }
  }
  return { format: best, read: most };
}

/** The property to start with: the one a format reads best, the first one where none reads. */
function bestEntry(model: GraphModel, entries: readonly CatalogEntry[]): CatalogEntry | undefined {
  let best = entries[0];
  let most = 0;
  for (const entry of entries) {
    const { read } = bestFormat(model, entry);
    if (read > most) {
      best = entry;
      most = read;
    }
  }
  return best;
}

/**
 * "Als Zeit lesen…" (board Graph084, frames 2, 7 and 25, "Für Geübte"): a property whose times
 * stand in the data as numbers or text other than ISO 8601, read with a format. A sample shows
 * how its first value reads and how many values the format reads; the bar then takes the
 * property as its source, and its range reads the values the same way.
 */
export function ReadAsTime({
  catalog,
  model,
  initial,
  day,
  onPick,
}: {
  catalog: readonly CatalogEntry[];
  model: GraphModel;
  /** The property to start with (a source whose values are no times), if any. */
  initial?: Pick<TimeSource, "target" | "property"> | undefined;
  /** How a day is written in the bar. */
  day: (ms: number) => string;
  onPick: (source: TimeSource) => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const targetId = useId();
  const propertyId = useId();
  const formatId = useId();
  const ownId = useId();
  const ownHint = useId();
  const ownError = useId();
  const entries = readableEntries(catalog);
  const targets = [...new Set(entries.map(targetKey))];
  const [start] = useState(
    () =>
      (initial === undefined
        ? undefined
        : entries.find(
            (e) =>
              e.property === initial.property &&
              JSON.stringify(e.target) === JSON.stringify(initial.target),
          )) ?? bestEntry(model, entries),
  );
  const [target, setTarget] = useState(start === undefined ? "" : targetKey(start));
  const [property, setProperty] = useState(start?.property ?? "");
  const entry = entries.find((e) => targetKey(e) === target && e.property === property);
  const [choice, setChoice] = useState(() =>
    start === undefined ? (TEXT_FORMATS[0] as string) : guessFormat(model, start),
  );
  const [own, setOwn] = useState("");
  const format = choice === OWN ? own.trim() : choice;
  const valid = validTimeFormat(format);

  const sample = useMemo(() => {
    if (entry === undefined) return null;
    const first = rawValues(model, entry, 1)[0];
    if (!valid) return { first, at: null, readable: 0, total: entry.inScope };
    const series = timeSeries(model, { target: entry.target, property: entry.property, format });
    return {
      first,
      at: first === undefined ? null : readTimeAs(first, format),
      readable: series.points.length,
      total: series.inScope,
    };
  }, [model, entry, format, valid]);

  if (entries.length === 0) {
    return <p className="graph-filterbar__note">{t("graphCanvas.time.readAsNoProperty")}</p>;
  }
  const options = entries.filter((e) => targetKey(e) === target);
  const ready = entry !== undefined && valid && (sample?.readable ?? 0) > 0;
  return (
    <div className="graph-filterbar__card graph-timebar__read-as">
      <label htmlFor={targetId}>{t("graphCanvas.time.ownTarget")}</label>
      <select
        id={targetId}
        className="input"
        value={target}
        data-autofocus=""
        onChange={(event) => {
          const next = event.target.value;
          setTarget(next);
          const first = entries.find((e) => targetKey(e) === next);
          setProperty(first?.property ?? "");
          if (first !== undefined) setChoice(guessFormat(model, first));
        }}
      >
        {targets.map((key) => {
          const found = entries.find((e) => targetKey(e) === key);
          return found === undefined ? null : (
            <option key={key} value={key}>
              {targetName(t, found.target)}
            </option>
          );
        })}
      </select>
      <label htmlFor={propertyId}>{t("graphCanvas.time.readAsProperty")}</label>
      <select
        id={propertyId}
        className="input"
        value={property}
        onChange={(event) => {
          const next = event.target.value;
          setProperty(next);
          const found = options.find((e) => e.property === next);
          if (found !== undefined) setChoice(guessFormat(model, found));
        }}
      >
        {options.map((e) => (
          <option key={e.property} value={e.property}>
            {e.property}
          </option>
        ))}
      </select>
      <label htmlFor={formatId}>{t("graphCanvas.time.readAsFormat")}</label>
      <select
        id={formatId}
        className="input"
        value={choice}
        onChange={(event) => setChoice(event.target.value)}
      >
        {[...EPOCH_FORMATS, ...TEXT_FORMATS].map((f) => (
          <option key={f} value={f}>
            {formatName(t, f)}
          </option>
        ))}
        <option value={OWN}>{t("graphCanvas.time.format.own")}</option>
      </select>
      {choice === OWN ? (
        <>
          <label htmlFor={ownId}>{t("graphCanvas.time.readAsOwn")}</label>
          <input
            id={ownId}
            className="input"
            value={own}
            maxLength={MAX_TIME_FORMAT_CHARS}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={own.trim() !== "" && !valid}
            aria-describedby={own.trim() !== "" && !valid ? `${ownError} ${ownHint}` : ownHint}
            onChange={(event) => setOwn(event.target.value)}
          />
          <p className="graph-filterbar__note" id={ownHint}>
            {t("graphCanvas.time.readAsOwnHint")}
          </p>
          {own.trim() !== "" && !valid ? (
            <p className="field__error" id={ownError}>
              {t("graphCanvas.time.readAsInvalid")}
            </p>
          ) : null}
        </>
      ) : null}
      {sample !== null && sample.first !== undefined && valid ? (
        <p className="graph-timebar__sample" role="status">
          {sample.at === null
            ? t("graphCanvas.time.readAsSampleNone", { value: propertyText(sample.first) })
            : t("graphCanvas.time.readAsSample", {
                value: propertyText(sample.first),
                time: day(sample.at),
              })}{" "}
          {t("graphCanvas.time.readAsCount", {
            count: number.format(sample.readable),
            total: number.format(sample.total),
          })}
        </p>
      ) : null}
      <p className="graph-filterbar__note">{t("graphCanvas.time.readAsZone")}</p>
      <button
        type="button"
        className="button button--secondary button--small"
        disabled={!ready}
        onClick={() => {
          if (ready) onPick({ target: entry.target, property: entry.property, format });
        }}
      >
        {t("graphCanvas.time.readAsApply")}
      </button>
    </div>
  );
}
