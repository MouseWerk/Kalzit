import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../../components/Icon";
import { placeMenu } from "../../../components/menuPlacement";
import { isInsideSelectPopup } from "../../../components/Select";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { isComposingKey } from "../../../lib/ime";
import { useEscapeLayer } from "../../../lib/layers";
import { matchesShortcut } from "../../../shortcuts/registry";
import type { GraphModel } from "../model";
import { parseConditionNumber } from "../style/evaluate";
import {
  conditionText,
  type FilterFormat,
  filterFormat,
  filterName,
  propertyName,
  targetName,
} from "./describe";
import {
  type CatalogEntry,
  type FilterOutcome,
  type FilterReport,
  filterValues,
  histogram,
  shownValues,
  valueCounts,
} from "./evaluate";
import {
  type FilterCondition,
  type FilterLimits,
  filterKey,
  type GraphFilter,
  type GraphFilterSet,
  newFilterId,
} from "./model";
import "../../../components/iconButton.css";
import "../graph.css";
import "./filters.css";

/** Suggestions in the empty bar: a text, a number and a time property, where the result has them. */
const SUGGESTIONS = 3;
/** Bars of a histogram in a card. */
const CARD_BINS = 24;
/** A day in ms: a time filter's end takes the whole day. */
const DAY_MS = 86_400_000;
/** A change of a range or a list is announced once the person pauses this long. */
const ANNOUNCE_DELAY_MS = 800;

export interface FilterBarProps {
  model: GraphModel;
  catalog: readonly CatalogEntry[];
  set: GraphFilterSet;
  outcome: FilterOutcome;
  limits: FilterLimits;
  /** A change; with a step's name it can be taken back in the view's history. */
  onChange: (next: GraphFilterSet, step?: string) => void;
  /** Says a change in the panel's live region. */
  announce: (text: string) => void;
  /** Changes when "+ Filter" should take the focus (Shift+F, the toolbar's button). */
  focusSignal: number;
  /** The link to the handbook's page about filters, where the page has one. */
  help: ReactNode;
}

type Open = { kind: "add" } | { kind: "card"; id: string } | null;

/**
 * The filter bar of a graph panel (board Graph084, frames 8 to 10, 25 to 27): one row under the
 * panel's tools with a chip per filter, "+ Filter", the count of what matches, dim or hide for the
 * whole bar and "Remove all". A chip opens its card: a histogram for numbers, a value list for
 * text, a range for times. Everything runs on the loaded result in the browser.
 */
export function FilterBar({
  model,
  catalog,
  set,
  outcome,
  limits,
  onChange,
  announce,
  focusSignal,
  help,
}: FilterBarProps) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const format = useMemo(() => filterFormat(language), [language]);
  const [open, setOpen] = useState<Open>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const chipRefs = useRef(new Map<string, HTMLButtonElement>());
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  // "+ Filter" takes the focus when the bar is opened from the keyboard or the toolbar.
  useEffect(() => {
    if (focusSignal > 0) addRef.current?.focus();
  }, [focusSignal]);

  const reportOf = (id: string) => outcome.reports.find((r) => r.id === id);
  const full = set.filters.length >= limits.maxFilters;

  // Changes of a range or a list are said once the person pauses (frame 26).
  const [pending, setPending] = useState<string | null>(null);
  const say = useEffectEvent((id: string) => {
    const filter = set.filters.find((f) => f.id === id);
    if (filter === undefined) return;
    announce(
      t("graphCanvas.filter.announce", {
        name: filterName(t, filter),
        condition: conditionText(t, format, filter.condition),
        nodes: number.format(outcome.counts.nodes),
        total: number.format(outcome.counts.totalNodes),
      }),
    );
  });
  useEffect(() => {
    if (pending === null) return;
    const timer = setTimeout(() => {
      say(pending);
      setPending(null);
    }, ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  function update(id: string, patch: Partial<GraphFilter>) {
    onChange({
      ...set,
      filters: set.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    });
    if (patch.condition !== undefined) setPending(id);
  }

  function add(entry: CatalogEntry) {
    const known = set.filters.find((f) => filterKey(f) === entry.key);
    if (known !== undefined) {
      openCard(known.id);
      return;
    }
    if (full) return;
    const condition: FilterCondition =
      entry.kind === "number"
        ? { kind: "range" }
        : entry.kind === "time"
          ? { kind: "time" }
          : { kind: "values", values: [] };
    const filter: GraphFilter = {
      id: newFilterId(set),
      target: entry.target,
      property: entry.property,
      keepMissing: true,
      condition,
    };
    const name = filterName(t, filter);
    onChange(
      { ...set, filters: [...set.filters, filter] },
      t("graphCanvas.filter.step.add", { name }),
    );
    announce(t("graphCanvas.filter.announceAdded", { name }));
    // The new chip is drawn first; its card opens from it.
    setOpen({ kind: "card", id: filter.id });
    setAnchor(null);
  }

  function openCard(id: string) {
    setOpen({ kind: "card", id });
    setAnchor(chipRefs.current.get(id) ?? null);
  }

  // A card opened for a new filter takes its chip as the anchor once the chip is there.
  useLayoutEffect(() => {
    if (open?.kind === "card" && anchor === null) {
      setAnchor(chipRefs.current.get(open.id) ?? addRef.current);
    }
  }, [open, anchor]);

  function close(returnFocus: boolean) {
    const back = anchor;
    setOpen(null);
    setAnchor(null);
    if (returnFocus) (back?.isConnected === true ? back : addRef.current)?.focus();
  }

  function remove(id: string) {
    const index = set.filters.findIndex((f) => f.id === id);
    if (open?.kind === "card" && open.id === id) {
      setOpen(null);
      setAnchor(null);
    }
    const removed = set.filters[index];
    if (removed === undefined) return;
    const name = filterName(t, removed);
    onChange(
      { ...set, filters: set.filters.filter((f) => f.id !== id) },
      t("graphCanvas.filter.step.remove", { name }),
    );
    announce(t("graphCanvas.filter.announceRemoved", { name }));
    // The focus goes to the next chip, or "+ Filter" after the last.
    const next = set.filters[index + 1] ?? set.filters[index - 1];
    requestAnimationFrame(() =>
      ((next === undefined ? null : chipRefs.current.get(next.id)) ?? addRef.current)?.focus(),
    );
  }

  function onChipKey(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (matchesShortcut("graphFilters.remove", event)) {
      event.preventDefault();
      remove(id);
    }
  }

  const openFilter =
    open?.kind === "card" ? (set.filters.find((f) => f.id === open.id) ?? null) : null;
  const suggestions = suggest(catalog);
  const counts = outcome.counts;
  const shownNodes = counts.nodes;
  const nothing = outcome.active && counts.nodes === 0 && counts.totalNodes > 0;
  const last = set.filters.at(-1);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of controls, not a field set
    <div className="graph-filterbar" role="group" aria-label={t("graphCanvas.filter.bar")}>
      <div className="graph-filterbar__row">
        {set.filters.length > 0 ? (
          <ul className="graph-filterbar__chips" aria-label={t("graphCanvas.filter.list")}>
            {set.filters.map((filter) => {
              const report = reportOf(filter.id);
              const missing = report?.state === "missing";
              const name = filterName(t, filter);
              return (
                <li key={filter.id} className="graph-filterbar__chip" data-state={report?.state}>
                  <button
                    ref={(element) => {
                      if (element === null) chipRefs.current.delete(filter.id);
                      else chipRefs.current.set(filter.id, element);
                    }}
                    type="button"
                    className="graph-filterbar__chip-open"
                    aria-haspopup="dialog"
                    aria-expanded={open?.kind === "card" && open.id === filter.id}
                    onClick={(event) => {
                      if (open?.kind === "card" && open.id === filter.id) close(false);
                      else {
                        setOpen({ kind: "card", id: filter.id });
                        setAnchor(event.currentTarget);
                      }
                    }}
                    onKeyDown={(event) => onChipKey(event, filter.id)}
                  >
                    <span className="graph-filterbar__chip-text">
                      {missing ? (
                        <>
                          <s>{name}</s>
                          <span className="visually-hidden">
                            {` ${t("graphCanvas.filter.missingShort")}`}
                          </span>
                        </>
                      ) : (
                        `${name}: ${conditionText(t, format, filter.condition)}`
                      )}
                    </span>
                    {report === undefined || missing ? null : (
                      <span className="graph-filterbar__chip-count">
                        {t("graphCanvas.filter.ofCount", {
                          count: number.format(report.matched),
                          total: number.format(report.inScope),
                        })}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="button button--ghost button--small icon-button graph-filterbar__chip-remove"
                    aria-label={t("graphCanvas.filter.removeOne", { name })}
                    title={t("graphCanvas.filter.removeOne", { name })}
                    onClick={() => remove(filter.id)}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <button
          ref={addRef}
          type="button"
          className="button button--ghost button--small graph-filterbar__add"
          aria-haspopup="dialog"
          aria-expanded={open?.kind === "add"}
          aria-label={t("graphCanvas.filter.addLabel")}
          aria-disabled={full ? true : undefined}
          title={full ? t("graphCanvas.filter.limit", { count: limits.maxFilters }) : undefined}
          onClick={(event) => {
            if (full) {
              announce(t("graphCanvas.filter.limit", { count: limits.maxFilters }));
              return;
            }
            if (open?.kind === "add") close(false);
            else {
              setOpen({ kind: "add" });
              setAnchor(event.currentTarget);
            }
          }}
        >
          <Icon name="plus" />
          {t("graphCanvas.filter.add")}
        </button>
        {set.filters.length > 0 ? (
          <div className="graph-filterbar__end">
            <span className="graph-filterbar__count">
              {set.mode === "hide"
                ? t("graphCanvas.filter.countHidden", {
                    nodes: number.format(shownNodes),
                    totalNodes: number.format(counts.totalNodes),
                    hidden: number.format(counts.totalNodes - shownNodes),
                  })
                : t("graphCanvas.filter.count", {
                    nodes: number.format(counts.nodes),
                    totalNodes: number.format(counts.totalNodes),
                    edges: number.format(counts.edges),
                    totalEdges: number.format(counts.totalEdges),
                  })}
            </span>
            {/* biome-ignore lint/a11y/useSemanticElements: two toggle buttons, not a field set */}
            <div
              className="graph__segmented"
              role="group"
              aria-label={t("graphCanvas.filter.mode")}
            >
              {(["dim", "hide"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="graph__segment"
                  aria-pressed={set.mode === mode}
                  onClick={() => {
                    if (set.mode === mode) return;
                    onChange({ ...set, mode }, t(`graphCanvas.filter.step.${mode}`));
                    announce(t(`graphCanvas.filter.announceMode.${mode}`));
                  }}
                >
                  {t(`graphCanvas.filter.${mode}`)}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() => {
                close(false);
                onChange(
                  { ...set, filters: [] },
                  t("graphCanvas.filter.step.removeAll", { count: set.filters.length }),
                );
                announce(t("graphCanvas.filter.announceRemovedAll"));
                requestAnimationFrame(() => addRef.current?.focus());
              }}
            >
              {t("graphCanvas.filter.removeAll")}
            </button>
          </div>
        ) : (
          <p className="graph-filterbar__empty">
            {catalog.length === 0 ? (
              t("graphCanvas.filter.noProperties")
            ) : (
              <>
                {t("graphCanvas.filter.empty")}{" "}
                {suggestions.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    className="button button--ghost button--small graph-filterbar__suggestion"
                    onClick={() => add(entry)}
                  >
                    {filterName(t, entry)}
                  </button>
                ))}
              </>
            )}{" "}
            {help}
          </p>
        )}
      </div>
      {nothing ? (
        <p className="graph-filterbar__nothing" role="status">
          {t("graphCanvas.filter.nothing", { count: number.format(set.filters.length) })}{" "}
          {last !== undefined && set.filters.length > 1
            ? `${t("graphCanvas.filter.nothingLast", { name: filterName(t, last) })} `
            : null}
          {last !== undefined && set.filters.length > 1 ? (
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() => remove(last.id)}
            >
              {t("graphCanvas.filter.removeLast")}
            </button>
          ) : null}
        </p>
      ) : null}
      {open !== null && anchor !== null ? (
        <FilterPopup
          anchor={anchor}
          label={
            openFilter === null
              ? t("graphCanvas.filter.addLabel")
              : t("graphCanvas.filter.card", { name: filterName(t, openFilter) })
          }
          version={open.kind === "add" ? "add" : open.id}
          onClose={close}
        >
          {open.kind === "add" ? (
            <AddFilter catalog={catalog} format={format} onPick={add} />
          ) : openFilter === null ? null : (
            <FilterCard
              model={model}
              filter={openFilter}
              entry={catalog.find((e) => e.key === filterKey(openFilter)) ?? null}
              report={reportOf(openFilter.id) ?? null}
              limits={limits}
              format={format}
              onUpdate={(patch) => update(openFilter.id, patch)}
              onRemove={() => remove(openFilter.id)}
            />
          )}
        </FilterPopup>
      ) : null}
    </div>
  );
}

/** A text, a number and a time property to start with, the first of each kind found. */
function suggest(catalog: readonly CatalogEntry[]): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const kind of ["text", "number", "time"] as const) {
    const found = catalog.find((e) => e.kind === kind && !e.property.startsWith("@"));
    if (found !== undefined) out.push(found);
  }
  return out.slice(0, SUGGESTIONS);
}

/** Elements that take the focus inside a popup, in order. */
function focusable(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]',
    ),
  );
}

/**
 * A card or the property list, drawn in the window under its chip (a sheet from the bottom on a
 * phone): Escape and a click outside close it, Tab past its end goes back to the bar.
 */
function FilterPopup({
  anchor,
  label,
  version,
  onClose,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  version: string;
  onClose: (returnFocus: boolean) => void;
  children: ReactNode;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const host = anchor.closest("main") ?? document.body;
  useEscapeLayer(true, () => onClose(true));

  // Placed when it opens and when it shows another card; the first control takes the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new card has another size
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (popup === null) return;
    placeMenu(anchor, popup);
    (popup.querySelector<HTMLElement>("[data-autofocus]") ?? focusable(popup)[0])?.focus();
  }, [anchor, version]);

  const outside = useEffectEvent((event: PointerEvent) => {
    const target = event.target;
    if (
      target instanceof Node &&
      !anchor.contains(target) &&
      popupRef.current?.contains(target) !== true &&
      !isInsideSelectPopup(target)
    ) {
      onClose(false);
    }
  });
  useEffect(() => {
    const pointer = (event: PointerEvent) => outside(event);
    document.addEventListener("pointerdown", pointer);
    return () => document.removeEventListener("pointerdown", pointer);
  }, []);

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const popup = popupRef.current;
    if (popup === null || event.key !== "Tab") return;
    const stops = focusable(popup).filter((element) => element.tabIndex >= 0);
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement === edge) {
      event.preventDefault();
      onClose(true);
    }
  }

  return createPortal(
    <div
      ref={popupRef}
      role="dialog"
      aria-label={label}
      className="menu toolbar-menu__list graph-filterbar__popup"
      onKeyDown={onKey}
    >
      {children}
    </div>,
    host,
  );
}

/** The properties of the result, grouped by label and edge type, with a search ("+ Filter"). */
function AddFilter({
  catalog,
  format,
  onPick,
}: {
  catalog: readonly CatalogEntry[];
  format: FilterFormat;
  onPick: (entry: CatalogEntry) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const searchId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLocaleLowerCase();
  const hits = catalog.filter(
    (entry) =>
      needle === "" ||
      propertyName(t, entry.property).toLocaleLowerCase().includes(needle) ||
      targetName(t, entry.target).toLocaleLowerCase().includes(needle),
  );
  const groups = new Map<string, { title: string; entries: CatalogEntry[] }>();
  for (const entry of hits) {
    const special = entry.property.startsWith("@");
    const key = special ? "@" : `${entry.target.kind}:${targetName(t, entry.target)}`;
    const title = special ? t("graphCanvas.filter.groupAll") : targetName(t, entry.target);
    const group = groups.get(key) ?? { title, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }

  function onListKey(event: KeyboardEvent<HTMLElement>) {
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-entry]") ?? [],
    );
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: HTMLButtonElement | undefined;
    if (event.key === "ArrowDown") next = items[index < 0 ? 0 : (index + 1) % items.length];
    else if (event.key === "ArrowUp") {
      next = items[index <= 0 ? items.length - 1 : index - 1];
    } else return;
    event.preventDefault();
    next?.focus();
  }

  return (
    <div className="graph-filterbar__add-list">
      <label className="visually-hidden" htmlFor={searchId}>
        {t("graphCanvas.filter.search")}
      </label>
      <input
        id={searchId}
        type="search"
        className="input graph-filterbar__search"
        placeholder={t("graphCanvas.filter.search")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onListKey}
        data-autofocus=""
        autoComplete="off"
      />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the entries */}
      <div ref={listRef} className="graph-filterbar__groups" onKeyDown={onListKey}>
        {hits.length === 0 ? (
          <p className="graph-filterbar__note">
            {catalog.length === 0
              ? t("graphCanvas.filter.noProperties")
              : t("graphCanvas.filter.noMatch", { query })}
          </p>
        ) : null}
        {[...groups.entries()].map(([key, group]) => (
          <section key={key} className="graph-filterbar__group" aria-label={group.title}>
            <h3 className="graph-filterbar__group-title">{group.title}</h3>
            {group.entries.map((entry) => (
              <button
                key={entry.key}
                type="button"
                data-entry=""
                className="graph-filterbar__entry"
                onClick={() => onPick(entry)}
              >
                <span className="graph-filterbar__entry-name">
                  {propertyName(t, entry.property)}
                </span>
                <span className="graph-filterbar__entry-kind">{entryText(t, format, entry)}</span>
              </button>
            ))}
          </section>
        ))}
      </div>
      <p className="graph-filterbar__note">{t("graphCanvas.filter.addNote")}</p>
    </div>
  );
}

/** "Zahl · 19 bis 349", "Text · 3 Werte", "Datum · 1. März 2026 bis 31. Mai 2026". */
function entryText(t: Translate, format: FilterFormat, entry: CatalogEntry): string {
  if (entry.kind === "text") {
    return t("graphCanvas.filter.entry.text", { count: entry.distinct });
  }
  const show = entry.kind === "number" ? format.number : format.time;
  return t(`graphCanvas.filter.entry.${entry.kind}`, {
    min: entry.min === null ? "" : show(entry.min),
    max: entry.max === null ? "" : show(entry.max),
  });
}

interface CardProps {
  model: GraphModel;
  filter: GraphFilter;
  entry: CatalogEntry | null;
  report: FilterReport | null;
  limits: FilterLimits;
  format: FilterFormat;
  onUpdate: (patch: Partial<GraphFilter>) => void;
  onRemove: () => void;
}

/** A filter's card: the kind of the data decides what it shows (frame 8). */
function FilterCard(props: CardProps) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const { filter, report, onUpdate, onRemove } = props;
  const keepId = useId();
  const kindWord = t(
    `graphCanvas.filter.kind.${filter.condition.kind === "range" ? "number" : filter.condition.kind === "values" ? "text" : "time"}`,
  );
  const missing = report?.state === "missing";
  const things =
    filter.target.kind === "node"
      ? t("graphCanvas.filter.things.nodes")
      : t("graphCanvas.filter.things.edges");
  return (
    <div className="graph-filterbar__card">
      <p className="graph-filterbar__card-head">
        <span className="graph-filterbar__card-name">{filterName(t, filter)}</span>
        <span className="graph-filterbar__entry-kind">{kindWord}</span>
      </p>
      {missing ? (
        <p className="graph-filterbar__note">
          {t("graphCanvas.filter.missing", { property: propertyName(t, filter.property) })}
        </p>
      ) : filter.condition.kind === "values" ? (
        <ValuesCard {...props} condition={filter.condition} />
      ) : (
        <RangeCard {...props} condition={filter.condition} />
      )}
      {missing ? null : (
        <>
          {report !== null && report.otherKind > 0 ? (
            <p className="graph-filterbar__note">
              {t("graphCanvas.filter.otherKind", {
                property: propertyName(t, filter.property),
                count: number.format(report.otherKind),
                total: number.format(report.inScope),
              })}
            </p>
          ) : null}
          <p className="graph-filterbar__keep">
            <input
              id={keepId}
              type="checkbox"
              checked={filter.keepMissing}
              onChange={(event) => onUpdate({ keepMissing: event.target.checked })}
            />
            <label htmlFor={keepId}>
              {t("graphCanvas.filter.keepMissing", {
                things,
                property: propertyName(t, filter.property),
              })}
              {report === null
                ? null
                : ` (${number.format(Math.max(0, report.inScope - report.withValue))})`}
            </label>
          </p>
        </>
      )}
      <p className="graph-filterbar__card-foot">
        <button type="button" className="button button--ghost button--small" onClick={onRemove}>
          {t("graphCanvas.filter.remove")}
        </button>
      </p>
    </div>
  );
}

/** Numbers and times: a histogram with two handles, and the ends typed (frame 8). */
function RangeCard({
  model,
  filter,
  entry,
  report,
  format,
  onUpdate,
  condition,
}: CardProps & { condition: Extract<FilterCondition, { kind: "range" | "time" }> }) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const time = condition.kind === "time";
  // Counted again only when the filter reads another property, not on every move of an end.
  const { target, property } = filter;
  const values = useMemo(
    () =>
      filterValues(model, { target, property }, time ? "time" : "number").map(
        (v) => v.value as number,
      ),
    [model, target, property, time],
  );
  const bins = useMemo(() => histogram(values, CARD_BINS), [values]);
  const [table, setTable] = useState(false);
  const fromId = useId();
  const toId = useId();
  const show = time ? format.time : format.number;
  const low = time ? condition.from : condition.min;
  const high = time ? condition.to : condition.max;
  const domainMin = entry?.min ?? bins[0]?.from ?? 0;
  const domainMax = entry?.max ?? bins.at(-1)?.to ?? 0;
  const integers = !time && values.every((v) => Number.isInteger(v));
  const step = integers ? 1 : domainMax > domainMin ? (domainMax - domainMin) / 200 : 1;
  const name = filterName(t, filter);
  const most = Math.max(1, ...bins.map((b) => b.count));

  function setEnds(nextLow: number | undefined, nextHigh: number | undefined) {
    // An end at the edge of the data is open, so values loaded later still pass.
    const lowOpen = nextLow === undefined || nextLow <= domainMin;
    const highOpen = nextHigh === undefined || nextHigh >= domainMax;
    let a = lowOpen ? undefined : nextLow;
    let b = highOpen ? undefined : nextHigh;
    if (a !== undefined && b !== undefined && a > b) [a, b] = [b, a];
    onUpdate({
      condition: time
        ? {
            kind: "time",
            ...(a === undefined ? {} : { from: a }),
            ...(b === undefined ? {} : { to: b }),
          }
        : {
            kind: "range",
            ...(a === undefined ? {} : { min: a }),
            ...(b === undefined ? {} : { max: b }),
          },
    });
  }

  const inRange = (from: number, to: number) =>
    (low === undefined || to >= low) && (high === undefined || from <= high);

  return (
    <>
      {bins.length === 0 ? null : table ? (
        <table className="graph-filterbar__table">
          <caption className="visually-hidden">
            {t("graphCanvas.filter.histogram", { name })}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t("graphCanvas.filter.tableRange")}</th>
              <th scope="col">{t("graphCanvas.filter.tableCount")}</th>
            </tr>
          </thead>
          <tbody>
            {bins.map((bin) => (
              <tr key={bin.from} data-in={inRange(bin.from, bin.to) ? "" : undefined}>
                <td>
                  {t("graphCanvas.filter.range.between", {
                    min: show(bin.from),
                    max: show(bin.to),
                  })}
                </td>
                <td>{number.format(bin.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="graph-filterbar__histogram">
          <svg
            className="graph-filterbar__bars"
            viewBox={`0 0 ${bins.length} 100`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {bins.map((bin, index) => {
              // At least a sliver, so an empty bin still shows where it lies.
              const height = Math.max((bin.count / most) * 100, 2);
              return (
                <rect
                  key={bin.from}
                  className="graph-filterbar__bar"
                  data-in={inRange(bin.from, bin.to) ? "" : undefined}
                  x={index + 0.05}
                  y={100 - height}
                  width={0.9}
                  height={height}
                />
              );
            })}
          </svg>
          {domainMax > domainMin ? (
            <div className="graph-filterbar__handles">
              <input
                type="range"
                className="graph-filterbar__handle"
                min={domainMin}
                max={domainMax}
                step={step}
                value={low ?? domainMin}
                aria-label={t("graphCanvas.filter.fromSlider", { name })}
                aria-valuetext={show(low ?? domainMin)}
                onChange={(event) => setEnds(Number(event.target.value), high)}
              />
              <input
                type="range"
                className="graph-filterbar__handle"
                min={domainMin}
                max={domainMax}
                step={step}
                value={high ?? domainMax}
                aria-label={t("graphCanvas.filter.toSlider", { name })}
                aria-valuetext={show(high ?? domainMax)}
                onChange={(event) => setEnds(low, Number(event.target.value))}
              />
            </div>
          ) : null}
        </div>
      )}
      <div className="graph-filterbar__ends">
        <span className="graph-filterbar__end-field">
          <label htmlFor={fromId}>{t("graphCanvas.filter.from")}</label>
          <EndInput
            id={fromId}
            time={time}
            value={low}
            onCommit={(next) => setEnds(next, high)}
            end="from"
          />
        </span>
        <span className="graph-filterbar__end-field">
          <label htmlFor={toId}>{t("graphCanvas.filter.to")}</label>
          <EndInput
            id={toId}
            time={time}
            value={high}
            onCommit={(next) => setEnds(low, next)}
            end="to"
          />
        </span>
        {bins.length === 0 ? null : (
          <button
            type="button"
            className="button button--ghost button--small"
            aria-pressed={table}
            onClick={() => setTable(!table)}
          >
            {t("graphCanvas.filter.asTable")}
          </button>
        )}
      </div>
      {report === null || entry === null || entry.min === null || entry.max === null ? null : (
        <p className="graph-filterbar__note">
          {t(time ? "graphCanvas.filter.timeSummary" : "graphCanvas.filter.numberSummary", {
            count: number.format(report.matched),
            total: number.format(report.inScope),
            min: show(entry.min),
            max: show(entry.max),
          })}
        </p>
      )}
    </>
  );
}

/** A typed end of a range: a number (point or comma) or a day; empty leaves the end open. */
function EndInput({
  id,
  time,
  value,
  onCommit,
  end,
}: {
  id: string;
  time: boolean;
  value: number | undefined;
  onCommit: (value: number | undefined) => void;
  end: "from" | "to";
}) {
  const shown =
    value === undefined
      ? ""
      : time
        ? new Date(end === "to" ? value - (DAY_MS - 1) : value).toISOString().slice(0, 10)
        : String(value);
  const [draft, setDraft] = useState<string | null>(null);
  // A typed number counts once it is complete (Enter, or leaving the field), so a range does not
  // jump while the digits come in; text that is no number leaves the end as it was.
  function commit() {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    if (text === "") onCommit(undefined);
    else {
      const parsed = parseConditionNumber(text);
      if (parsed !== null) onCommit(parsed);
    }
  }
  if (time) {
    return (
      <input
        id={id}
        type="date"
        className="input graph-filterbar__end-input"
        value={shown}
        onChange={(event) => {
          const text = event.target.value;
          if (text === "") {
            onCommit(undefined);
            return;
          }
          const start = Date.parse(`${text}T00:00:00Z`);
          if (Number.isFinite(start)) onCommit(end === "to" ? start + DAY_MS - 1 : start);
        }}
      />
    );
  }
  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      className="input graph-filterbar__end-input"
      value={draft ?? shown}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isComposingKey(event)) commit();
      }}
      onBlur={commit}
    />
  );
}

/** Text: the values with their counts, "or" between the chosen ones (frame 8). */
function ValuesCard({
  model,
  filter,
  limits,
  report,
  onUpdate,
  condition,
}: CardProps & { condition: Extract<FilterCondition, { kind: "values" }> }) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const [search, setSearch] = useState("");
  const searchId = useId();
  const unusableId = useId();
  const { target, property } = filter;
  const counts = useMemo(
    () => valueCounts(filterValues(model, { target, property }, "text")),
    [model, target, property],
  );
  const usable = counts.filter((c) => c.usable).map((c) => c.value);
  const unusable = counts.length - usable.length;
  const { shown, total, more } = shownValues(
    counts,
    condition.values,
    search,
    limits.maxFilterValues,
  );
  const chosen = new Set(condition.values);
  const full = condition.values.length >= limits.maxFilterValues;
  // "All" or "Invert" past the limit changes nothing and says why (never a silent cut).
  const [tooMany, setTooMany] = useState<number | null>(null);

  function choose(values: readonly string[]) {
    const next = [...new Set(values)];
    if (next.length > limits.maxFilterValues) {
      setTooMany(next.length);
      return;
    }
    setTooMany(null);
    onUpdate({ condition: { kind: "values", values: next } });
  }

  return (
    <>
      <label className="visually-hidden" htmlFor={searchId}>
        {t("graphCanvas.filter.searchValues")}
      </label>
      <input
        id={searchId}
        type="search"
        className="input graph-filterbar__search"
        placeholder={t("graphCanvas.filter.searchValues")}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        data-autofocus=""
        autoComplete="off"
      />
      <ul className="graph-filterbar__values" aria-label={filterName(t, filter)}>
        {shown.map((item) => {
          const checked = chosen.has(item.value);
          return (
            <li key={item.value} className="graph-filterbar__value">
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && (full || !item.usable)}
                  aria-describedby={item.usable ? undefined : unusableId}
                  onChange={() =>
                    choose(
                      checked
                        ? condition.values.filter((v) => v !== item.value)
                        : [...condition.values, item.value],
                    )
                  }
                />
                <span className="graph-filterbar__value-text">{item.value}</span>
                <span className="graph-filterbar__value-count">{number.format(item.count)}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {total > shown.length && search.trim() === "" ? (
        <p className="graph-filterbar__note">
          {t("graphCanvas.filter.valuesShown", {
            shown: number.format(shown.length),
            total: number.format(total),
          })}
        </p>
      ) : null}
      {more ? (
        <p className="graph-filterbar__note">
          {t("graphCanvas.filter.refineSearch", { shown: number.format(shown.length) })}
        </p>
      ) : null}
      {unusable > 0 ? (
        <p className="graph-filterbar__note" id={unusableId}>
          {t("graphCanvas.filter.valuesUnusable", { count: number.format(unusable) })}
        </p>
      ) : null}
      <p className="graph-filterbar__value-tools">
        <button
          type="button"
          className="button button--ghost button--small"
          onClick={() => choose(usable)}
        >
          {t("graphCanvas.filter.all")}
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          onClick={() => choose([])}
        >
          {t("graphCanvas.filter.none")}
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          onClick={() => choose(usable.filter((v) => !chosen.has(v)))}
        >
          {t("graphCanvas.filter.invert")}
        </button>
      </p>
      {tooMany === null ? null : (
        <p className="graph-filterbar__note" role="alert">
          {t("graphCanvas.filter.valuesTooMany", {
            count: number.format(tooMany),
            limit: number.format(limits.maxFilterValues),
          })}
        </p>
      )}
      <p className="graph-filterbar__note">
        {condition.values.length === 0
          ? t("graphCanvas.filter.valuesOpen")
          : t("graphCanvas.filter.valuesSummary", {
              count: number.format(condition.values.length),
              total: number.format(total),
            })}
        {full ? ` ${t("graphCanvas.filter.valuesLimit", { count: limits.maxFilterValues })}` : ""}
        {report === null
          ? ""
          : ` ${t("graphCanvas.filter.ofCount", {
              count: number.format(report.matched),
              total: number.format(report.inScope),
            })}`}
      </p>
    </>
  );
}
