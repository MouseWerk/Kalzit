import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { saveFile } from "../../../analysis/api";
import { Button } from "../../../components/Button";
import { Card, CardBody } from "../../../components/Card";
import { Checkbox } from "../../../components/Checkbox";
import { Input } from "../../../components/Field";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { Select } from "../../../components/Select";
import {
  exportHeld,
  fetchHeldCatalog,
  fetchHeldDistribution,
  type GroupLevel,
  type HeldCatalogEntry,
  type HeldExportFormat,
  type HeldRef,
} from "../../../features/datasources/heldResults";
import { errorReason, reasonText } from "../../../features/datasources/reasons";
import { useI18n } from "../../../i18n/i18n";
import { isComposingKey } from "../../../lib/ime";
import {
  conditionText,
  filterFormat,
  filterName,
  propertyName,
  targetName,
} from "../filters/describe";
import {
  type FilterCondition,
  type FilterMode,
  type FilterTarget,
  type GraphFilter,
  type GraphFilterSet,
  newFilterId,
} from "../filters/model";
import { unsupported } from "./heldSteps";
import "./held.css";

/**
 * The filter bar, the time bar and the files of a held result (board Graph087, frames 13 and
 * 16): the numbers come from the server and hold for the whole result, not for what is drawn.
 * Filters are a view like the groups: nothing here changes the result or the query.
 */

const CATALOG_KEY = "graph-held-catalog";
const DISTRIBUTION_KEY = "graph-held-distribution";
/** The time bar's filter: one per view, as the time bar of 0.8.4 keeps one. */
export const TIME_FILTER_ID = "held-time";

function useCatalog(held: HeldRef) {
  return useQuery({
    queryKey: [CATALOG_KEY, held.orgId, held.resultId],
    queryFn: ({ signal }) => fetchHeldCatalog(held, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

function useDistribution(held: HeldRef, entry: HeldCatalogEntry | undefined) {
  return useQuery({
    queryKey: [DISTRIBUTION_KEY, held.orgId, held.resultId, entry?.target, entry?.property],
    queryFn: ({ signal }) =>
      fetchHeldDistribution(
        held,
        {
          target: (entry as HeldCatalogEntry).target,
          property: (entry as HeldCatalogEntry).property,
        },
        signal,
      ),
    enabled: entry !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

function entryKey(entry: HeldCatalogEntry): string {
  const scope =
    entry.target.kind === "node" ? `n:${entry.target.label ?? ""}` : `e:${entry.target.type ?? ""}`;
  return `${scope}|${entry.property}`;
}

function filterTarget(entry: HeldCatalogEntry): FilterTarget {
  if (entry.target.kind === "node") {
    return entry.target.label === undefined
      ? { kind: "node" }
      : { kind: "node", label: entry.target.label };
  }
  return entry.target.type === undefined
    ? { kind: "edge" }
    : { kind: "edge", type: entry.target.type };
}

function failureText(t: ReturnType<typeof useI18n>["t"], error: unknown, fallback: string): string {
  const reason = errorReason(error);
  return (reason === undefined ? undefined : reasonText(t, reason)) ?? fallback;
}

/** A bar's height as a share of the tallest, at least a sliver so an empty count still shows. */
function shareOf(count: number, top: number): string {
  return `${Math.max(2, Math.round((count / top) * 100))}%`;
}

/** Bars of a histogram, drawn only: the numbers stand beside them for screen readers. */
function Bars({ counts }: { counts: readonly number[] }) {
  const top = Math.max(1, ...counts);
  return (
    <div className="graph-held__bars" aria-hidden="true">
      {counts.map((count, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its place
          key={i}
          className="graph-held__bars-bar"
          ref={(element) => element?.style.setProperty("--graph-held-share", shareOf(count, top))}
        />
      ))}
    </div>
  );
}

/** "Filter" over a held result: mode, the filters set, and one more from the whole result. */
export function HeldFilterCard({
  held,
  set,
  onChange,
  onAdopt,
  onClose,
}: {
  held: HeldRef;
  set: GraphFilterSet;
  onChange: (set: GraphFilterSet) => void;
  /** "Als Schritt übernehmen", where the panel takes steps. */
  onAdopt?: (() => void) | undefined;
  onClose: () => void;
}) {
  const { t, dateLocale, language } = useI18n();
  const titleId = useId();
  const format = useMemo(() => filterFormat(dateLocale), [dateLocale]);
  const number = useMemo(() => new Intl.NumberFormat(language), [language]);
  const catalog = useCatalog(held);
  const entries = (catalog.data ?? []).filter((e) => e.kind !== "time");
  const [chosen, setChosen] = useState("");
  const entry = entries.find((e) => entryKey(e) === chosen);
  const distribution = useDistribution(held, entry);
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [values, setValues] = useState<string[]>([]);
  const [keepMissing, setKeepMissing] = useState(true);
  const aside = set.filters.filter(unsupported).length;
  const shown = set.filters;

  function choose(key: string) {
    setChosen(key);
    setMin("");
    setMax("");
    setValues([]);
  }

  function add() {
    if (entry === undefined) return;
    let condition: FilterCondition;
    if (entry.kind === "text") {
      condition = { kind: "values", values };
    } else {
      const low = min.trim() === "" ? undefined : Number(min);
      const high = max.trim() === "" ? undefined : Number(max);
      condition = {
        kind: "range",
        ...(low === undefined || Number.isNaN(low) ? {} : { min: low }),
        ...(high === undefined || Number.isNaN(high) ? {} : { max: high }),
      };
    }
    const filter: GraphFilter = {
      id: newFilterId(set),
      target: filterTarget(entry),
      property: entry.property,
      keepMissing,
      condition,
    };
    onChange({ ...set, filters: [...set.filters, filter] });
    choose("");
  }

  return (
    <Card
      className="graph-held__card"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isComposingKey(event)) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <CardBody>
        <div className="graph-held__stack">
          <h3 id={titleId} className="graph-held__levels-title">
            {t("graphCanvas.held.filters.title")}
          </h3>
          <p className="graph-held__hint">{t("graphCanvas.held.filters.hint")}</p>
          <SegmentedControl<FilterMode>
            label={t("graphCanvas.held.filters.mode")}
            value={set.mode}
            options={[
              { value: "dim", label: t("graphCanvas.held.filters.dim") },
              { value: "hide", label: t("graphCanvas.held.filters.hide") },
            ]}
            onChange={(mode) => onChange({ ...set, mode })}
          />
          {shown.length === 0 ? null : (
            <ul className="graph-held__filter-list">
              {shown.map((filter) => (
                <li key={filter.id} className="graph-held__filter">
                  <span>
                    <span className="graph-held__filter-name">{filterName(t, filter)}</span>{" "}
                    <span className="graph-held__hint">
                      {unsupported(filter)
                        ? t("graphCanvas.held.filters.notHere")
                        : conditionText(t, format, filter.condition)}
                    </span>
                  </span>
                  <Button
                    size="small"
                    variant="ghost"
                    onClick={() =>
                      onChange({ ...set, filters: set.filters.filter((f) => f.id !== filter.id) })
                    }
                  >
                    {t("graphCanvas.held.filters.remove", { name: filterName(t, filter) })}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {aside === 0 ? null : (
            <p className="graph-held__hint">
              {t("graphCanvas.held.filters.aside", { count: number.format(aside) })}
            </p>
          )}
          {catalog.isError ? (
            <p className="graph-held__hint">
              {failureText(t, catalog.error, t("graphCanvas.held.filters.failed"))}
            </p>
          ) : (
            <Select
              aria-label={t("graphCanvas.held.filters.add")}
              value={chosen}
              disabled={catalog.data === undefined}
              onChange={choose}
            >
              <option value="">{t("graphCanvas.held.filters.add")}</option>
              {entries.map((e) => (
                <option key={entryKey(e)} value={entryKey(e)}>
                  {t("graphCanvas.filter.name", {
                    target: targetName(t, filterTarget(e)),
                    property: propertyName(t, e.property),
                  })}
                </option>
              ))}
            </Select>
          )}
          {entry === undefined ? null : distribution.data === undefined ? (
            <p className="graph-held__hint">
              {distribution.isError
                ? failureText(t, distribution.error, t("graphCanvas.held.filters.failed"))
                : t("graphCanvas.held.filters.counting")}
            </p>
          ) : (
            <div className="graph-held__filter-new">
              <p className="graph-held__hint">
                {t("graphCanvas.held.filters.withValue", {
                  count: number.format(distribution.data.withValue),
                  of: number.format(distribution.data.inScope),
                })}
              </p>
              {entry.kind === "text" ? (
                <ul className="graph-held__value-list">
                  {(distribution.data.values ?? []).map((v) => (
                    <li key={v.value}>
                      <Checkbox
                        checked={values.includes(v.value)}
                        onChange={(event) =>
                          setValues((all) =>
                            event.target.checked
                              ? [...all, v.value]
                              : all.filter((x) => x !== v.value),
                          )
                        }
                        label={t("graphCanvas.held.filters.valueCount", {
                          value: v.value,
                          count: number.format(v.count),
                        })}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <Bars counts={(distribution.data.bins ?? []).map((b) => b.count)} />
                  <div className="graph-held__actions">
                    <Input
                      type="number"
                      aria-label={t("graphCanvas.held.filters.min")}
                      placeholder={
                        entry.min === undefined
                          ? t("graphCanvas.held.filters.min")
                          : format.number(entry.min)
                      }
                      value={min}
                      onChange={(event) => setMin(event.target.value)}
                    />
                    <Input
                      type="number"
                      aria-label={t("graphCanvas.held.filters.max")}
                      placeholder={
                        entry.max === undefined
                          ? t("graphCanvas.held.filters.max")
                          : format.number(entry.max)
                      }
                      value={max}
                      onChange={(event) => setMax(event.target.value)}
                    />
                  </div>
                </>
              )}
              <Checkbox
                checked={keepMissing}
                onChange={(event) => setKeepMissing(event.target.checked)}
                label={t("graphCanvas.held.filters.keepMissing")}
              />
            </div>
          )}
          <div className="graph-held__actions">
            {entry === undefined ? null : (
              <Button size="small" variant="primary" onClick={add}>
                {t("graphCanvas.held.filters.apply")}
              </Button>
            )}
            {onAdopt === undefined || set.filters.length === 0 ? null : (
              <Button size="small" onClick={onAdopt}>
                {t("graphCanvas.held.adopt.action")}
              </Button>
            )}
            <Button size="small" variant="ghost" onClick={onClose}>
              {t("graphCanvas.held.levels.done")}
            </Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}

/**
 * "Zeit" over a held result: the histogram of one time property of the whole result; a bar picks
 * its span, Shift with a bar reaches to it. The range is a time filter worked out on the server.
 */
export function HeldTimeCard({
  held,
  set,
  onChange,
  onClose,
}: {
  held: HeldRef;
  set: GraphFilterSet;
  onChange: (set: GraphFilterSet) => void;
  onClose: () => void;
}) {
  const { t, dateLocale, language } = useI18n();
  const titleId = useId();
  const format = useMemo(() => filterFormat(dateLocale), [dateLocale]);
  const number = useMemo(() => new Intl.NumberFormat(language), [language]);
  const catalog = useCatalog(held);
  const times = (catalog.data ?? []).filter((e) => e.kind === "time");
  const current = set.filters.find((f) => f.id === TIME_FILTER_ID);
  const [chosen, setChosen] = useState(() =>
    current === undefined
      ? ""
      : `${current.target.kind === "node" ? `n:${current.target.label ?? ""}` : `e:${current.target.type ?? ""}`}|${current.property}`,
  );
  const entry = times.find((e) => entryKey(e) === chosen) ?? (chosen === "" ? times[0] : undefined);
  const distribution = useDistribution(held, entry);
  const bins = distribution.data?.bins ?? [];
  const anchor = useRef<number | null>(null);
  const bars = useRef<(HTMLButtonElement | null)[]>([]);
  const [focus, setFocus] = useState(0);
  const range =
    current?.condition.kind === "time"
      ? { from: current.condition.from, to: current.condition.to }
      : null;

  function setRange(from: number, to: number) {
    if (entry === undefined) return;
    const filter: GraphFilter = {
      id: TIME_FILTER_ID,
      target: filterTarget(entry),
      property: entry.property,
      keepMissing: true,
      condition: { kind: "time", from, to },
    };
    onChange({ ...set, filters: [...set.filters.filter((f) => f.id !== TIME_FILTER_ID), filter] });
  }

  function pick(at: number, extend: boolean) {
    const bin = bins[at];
    if (bin === undefined) return;
    const start = extend && anchor.current !== null ? anchor.current : at;
    if (!extend) anchor.current = at;
    const low = bins[Math.min(start, at)] ?? bin;
    const high = bins[Math.max(start, at)] ?? bin;
    setRange(low.from, high.to);
  }

  function onBarKey(event: KeyboardEvent<HTMLButtonElement>, at: number) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = Math.min(bins.length - 1, Math.max(0, at + step));
    setFocus(next);
    bars.current[next]?.focus();
    if (event.shiftKey) pick(next, true);
  }

  const top = Math.max(1, ...bins.map((b) => b.count));
  return (
    <Card
      className="graph-held__card"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isComposingKey(event)) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <CardBody>
        <div className="graph-held__stack">
          <h3 id={titleId} className="graph-held__levels-title">
            {t("graphCanvas.held.time.title")}
          </h3>
          {catalog.data !== undefined && times.length === 0 ? (
            <p className="graph-held__hint">{t("graphCanvas.held.time.none")}</p>
          ) : (
            <>
              <Select
                aria-label={t("graphCanvas.held.time.property")}
                value={entry === undefined ? "" : entryKey(entry)}
                disabled={catalog.data === undefined}
                onChange={(key) => {
                  setChosen(key);
                  anchor.current = null;
                }}
              >
                {times.map((e) => (
                  <option key={entryKey(e)} value={entryKey(e)}>
                    {t("graphCanvas.filter.name", {
                      target: targetName(t, filterTarget(e)),
                      property: propertyName(t, e.property),
                    })}
                  </option>
                ))}
              </Select>
              <p className="graph-held__hint">{t("graphCanvas.held.time.hint")}</p>
              {bins.length === 0 ? (
                <p className="graph-held__hint">
                  {distribution.isError
                    ? failureText(t, distribution.error, t("graphCanvas.held.filters.failed"))
                    : t("graphCanvas.held.filters.counting")}
                </p>
              ) : (
                <fieldset className="graph-held__time">
                  <legend className="visually-hidden">{t("graphCanvas.held.time.bars")}</legend>
                  {bins.map((bin, at) => {
                    const inside =
                      range !== null &&
                      (range.from === undefined || bin.to >= range.from) &&
                      (range.to === undefined || bin.from <= range.to);
                    return (
                      <button
                        // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its place
                        key={at}
                        ref={(el) => {
                          bars.current[at] = el;
                        }}
                        type="button"
                        className="graph-held__time-bar"
                        data-inside={inside ? "true" : undefined}
                        tabIndex={at === focus ? 0 : -1}
                        aria-pressed={inside}
                        aria-label={t("graphCanvas.held.time.bar", {
                          from: format.time(bin.from),
                          to: format.time(bin.to),
                          count: number.format(bin.count),
                        })}
                        onClick={(event) => pick(at, event.shiftKey)}
                        onKeyDown={(event) => onBarKey(event, at)}
                      >
                        <span
                          className="graph-held__time-fill"
                          ref={(element) =>
                            element?.style.setProperty(
                              "--graph-held-share",
                              shareOf(bin.count, top),
                            )
                          }
                        />
                      </button>
                    );
                  })}
                </fieldset>
              )}
              <p className="graph-held__hint" aria-live="polite">
                {range === null
                  ? t("graphCanvas.held.time.all")
                  : conditionText(t, format, {
                      kind: "time",
                      ...(range.from === undefined ? {} : { from: range.from }),
                      ...(range.to === undefined ? {} : { to: range.to }),
                    })}
              </p>
            </>
          )}
          <div className="graph-held__actions">
            {current === undefined ? null : (
              <Button
                size="small"
                onClick={() => {
                  anchor.current = null;
                  onChange({ ...set, filters: set.filters.filter((f) => f.id !== TIME_FILTER_ID) });
                }}
              >
                {t("graphCanvas.held.time.clear")}
              </Button>
            )}
            <Button size="small" variant="ghost" onClick={onClose}>
              {t("graphCanvas.held.levels.done")}
            </Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}

const GRAPH_FORMATS: readonly HeldExportFormat[] = ["graphml", "json", "csvNodes", "csvEdges"];

/**
 * "Exportieren" of a held result (frame 16): the whole result or only what is drawn as a graph
 * file, or the groups or bundles of the view as a table. Groups never stand in a graph file as
 * nodes. The server writes the file from what it holds; the progress is the download's.
 */
export function HeldExportCard({
  held,
  view,
  drawn,
  title,
  onClose,
}: {
  held: HeldRef;
  view: { levels: readonly GroupLevel[]; filters?: GraphFilterSet; expand: readonly string[] };
  /** The real nodes drawn now ("Nur Gezeichnetes"). */
  drawn: readonly string[];
  title: string | null;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const titleId = useId();
  const [format, setFormat] = useState<HeldExportFormat>("graphml");
  const [scope, setScope] = useState<"whole" | "drawn">("whole");
  const [running, setRunning] = useState<AbortController | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const graphFile = GRAPH_FORMATS.includes(format);

  async function run() {
    const controller = new AbortController();
    setRunning(controller);
    setFailure(null);
    setDone(null);
    try {
      const file = await exportHeld(
        held,
        {
          format,
          language: language === "de" ? "de" : "en",
          levels: view.levels,
          ...(view.filters === undefined ? {} : { filters: view.filters }),
          expand: view.expand,
          ...(graphFile && scope === "drawn" ? { nodes: drawn } : {}),
          ...(title === null || title.trim() === "" ? {} : { title }),
        },
        controller.signal,
      );
      saveFile(file);
      setDone(file.filename);
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailure(failureText(t, error, t("graphCanvas.held.export.failed")));
      }
    } finally {
      setRunning(null);
    }
  }

  return (
    <Card
      className="graph-held__card"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isComposingKey(event)) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <CardBody>
        <div className="graph-held__stack">
          <h3 id={titleId} className="graph-held__levels-title">
            {t("graphCanvas.held.export.title")}
          </h3>
          <Select
            aria-label={t("graphCanvas.held.export.format")}
            value={format}
            onChange={(value) => setFormat(value as HeldExportFormat)}
          >
            <option value="graphml">{t("graphCanvas.held.export.graphml")}</option>
            <option value="json">{t("graphCanvas.held.export.json")}</option>
            <option value="csvNodes">{t("graphCanvas.held.export.csvNodes")}</option>
            <option value="csvEdges">{t("graphCanvas.held.export.csvEdges")}</option>
            <option value="csvGroups">{t("graphCanvas.held.export.csvGroups")}</option>
            <option value="csvBundles">{t("graphCanvas.held.export.csvBundles")}</option>
          </Select>
          {graphFile ? (
            <SegmentedControl<"whole" | "drawn">
              label={t("graphCanvas.held.export.scope")}
              value={scope}
              options={[
                { value: "whole", label: t("graphCanvas.held.export.whole") },
                {
                  value: "drawn",
                  label: t("graphCanvas.held.export.drawn"),
                  disabled: drawn.length === 0,
                },
              ]}
              onChange={setScope}
            />
          ) : null}
          <p className="graph-held__hint">
            {graphFile ? t("graphCanvas.held.export.noGroups") : t("graphCanvas.held.export.view")}
          </p>
          {running === null ? null : (
            <p className="graph-held__hint" role="status">
              {t("graphCanvas.held.export.running")}
            </p>
          )}
          {failure === null ? null : (
            <p className="graph-held__hint" role="alert">
              {failure}
            </p>
          )}
          {done === null ? null : (
            <p className="graph-held__hint" role="status">
              {t("graphCanvas.held.export.done", { name: done })}
            </p>
          )}
          <div className="graph-held__actions">
            {running === null ? (
              <Button size="small" variant="primary" onClick={() => void run()}>
                {t("graphCanvas.held.export.action")}
              </Button>
            ) : (
              <Button size="small" onClick={() => running.abort()}>
                {t("graphCanvas.held.export.cancel")}
              </Button>
            )}
            <Button size="small" variant="ghost" onClick={onClose}>
              {t("graphCanvas.held.levels.done")}
            </Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
