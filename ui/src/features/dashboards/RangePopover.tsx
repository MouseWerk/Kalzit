// The time picker's popover: quick ranges with a search, recently used ranges, an absolute range
// typed or picked on a calendar, copy and paste. Its own chunk, fetched in the background once a
// picker shows (TimeRangePicker.tsx), so a page with a picker does not wait for it.
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { IconButton } from "../../components/IconButton";
import { placeUnderButton, tokenPx } from "../../components/menuPlacement";
import { useI18n } from "../../i18n/i18n";
import { isComposingKey } from "../../lib/ime";
import { useEscapeLayer } from "../../lib/layers";
import { type TimeSettings, useTimeSettings, zoneOption } from "../../lib/timeSettings";
import { wallOf } from "../../lib/zonedTime";
import { Calendar, type Day, dayText } from "./Calendar";
import { useRangeClipboard } from "./rangeClipboard";
import { presetLabel, rangeLabel, zoneOffset } from "./rangeLabel";
import { readRecentRanges } from "./recentRanges";
import {
  delayedNow,
  isRelative,
  PRESETS,
  presetOf,
  resolveRange,
  resolveTime,
  type TextRange,
  toStoredAbsolute,
} from "./timeRange";
import "./dashboards.css";
import "./toolbar.css";

/** "2026-10-20 08:00" is accepted like the ISO form with a T. */
function normalize(text: string): string {
  return text.trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d)/, "$1T$2");
}

/** Absolute input is stored as an ISO time in UTC; relative text is stored as typed. */
function toStored(text: string, settings: TimeSettings): string {
  const value = normalize(text);
  if (isRelative(value)) {
    return value;
  }
  const time = resolveTime(value, Date.now(), false, settings);
  return time === null ? value : toStoredAbsolute(time);
}

/** The zone's name and offset, as the picker's footer shows it: "Europe/Berlin, GMT+2". */
function zoneText(language: string, zone: string | null): string {
  const name = zone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = zoneOffset(language, zone);
  return offset === "" ? name : `${name}, ${offset}`;
}

/**
 * Under the button, its right edge on the button's, moved sideways to stay inside the window (a
 * button near the left edge would push it out on the left); above the button when there is more
 * room there. On a phone across the width (toolbar.css).
 */
function placePopover(button: HTMLElement | null, popover: HTMLElement | null) {
  if (button === null || popover === null) {
    return;
  }
  const box = button.getBoundingClientRect();
  const { width } = popover.getBoundingClientRect();
  // The whole content's height, not what an earlier limit lets show.
  const height = popover.scrollHeight + popover.offsetHeight - popover.clientHeight;
  const place = placeUnderButton(
    box,
    { width, height },
    {
      width: document.documentElement.clientWidth || window.innerWidth,
      height: document.documentElement.clientHeight || window.innerHeight,
    },
    tokenPx(popover, "--space-4"),
    tokenPx(popover, "--space-1"),
  );
  popover.style.setProperty("--popover-left", `${place.left}px`);
  popover.style.setProperty("--popover-top", place.top === undefined ? "auto" : `${place.top}px`);
  popover.style.setProperty(
    "--popover-bottom",
    place.bottom === undefined ? "auto" : `${place.bottom}px`,
  );
  popover.style.setProperty("--popover-max", `${place.maxHeight}px`);
}

export function RangePopover({
  id,
  anchor,
  value,
  userId,
  dashboardZone,
  nowDelay,
  onClose,
  onApply,
}: {
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  value: TextRange;
  userId: string | undefined;
  dashboardZone: boolean;
  nowDelay: string | undefined;
  onClose: (returnFocus: boolean) => void;
  onApply: (range: TextRange) => void;
}) {
  const { t, language } = useI18n();
  const settings = useTimeSettings();
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const fromId = useId();
  const toId = useId();
  const hintId = useId();
  const searchId = useId();
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const [submitted, setSubmitted] = useState(false);
  const [query, setQuery] = useState("");
  // Which end the calendar picks: open for the start, then for the end.
  const [calendar, setCalendar] = useState<"from" | "to" | null>(null);
  const [recent] = useState(() => (userId === undefined ? [] : readRecentRanges(userId)));
  const current = presetOf(value);
  const clipboard = useRangeClipboard();
  // "Now" as the dashboard reads it, so the preview shows the range its queries will get.
  const now = delayedNow(Date.now(), nowDelay, settings);
  const resolved = resolveRange({ from: normalize(from), to: normalize(to) }, now, settings);
  const format = new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    timeStyle: "medium",
    ...zoneOption(settings.timeZone),
  });
  const problem = resolved.ok ? undefined : t(`dashboards.time.error.${resolved.error}`);
  const fiscal = settings.fiscalYearStartMonth !== undefined;
  const needle = query.trim().toLowerCase();
  const presets = PRESETS.filter((preset) => fiscal || preset.fiscal !== true).filter(
    (preset) =>
      needle === "" ||
      presetLabel(t, preset).toLowerCase().includes(needle) ||
      `${preset.from} ${preset.to}`.toLowerCase().includes(needle),
  );

  useEscapeLayer(true, () => onClose(true));

  // Placed as it opens, and again when only the window's height changes (see below).
  useLayoutEffect(() => {
    placePopover(anchor.current, ref.current);
  }, [anchor]);

  // The search takes focus, except on a touch screen, where it would open the soft keyboard over
  // the list the person came for.
  useLayoutEffect(() => {
    if (window.matchMedia?.("(pointer: coarse)").matches !== true) {
      searchRef.current?.focus();
    }
  }, []);

  // A click outside closes it without pulling focus back; so does a change of the window's width.
  // A change of its height alone (a phone's soft keyboard) leaves it open and places it again, so
  // it neither runs past the lower edge nor, opened above its button, grows over it. The page may
  // move the button only after the resize (a header that gets compact in a low window), and a
  // scroll outside the popover can move it too: it is placed again over the next two frames.
  useEffect(() => {
    let frame = 0;
    const place = () => placePopover(anchor.current, ref.current);
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        place();
        frame = requestAnimationFrame(place);
      });
    };
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (
        target instanceof Node &&
        ref.current?.contains(target) !== true &&
        anchor.current?.contains(target) !== true
      ) {
        onClose(false);
      }
    }
    let width = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        onClose(false);
      } else {
        place();
        follow();
      }
    };
    // Scrolling in the popover's own lists moves nothing outside it.
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && ref.current?.contains(event.target) === true)) {
        follow();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [anchor, onClose]);

  // Tab past the last control (or before the first) leaves the popover and closes it.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") {
      return;
    }
    const items = Array.from(
      ref.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]):not([tabindex="-1"]), input, [tabindex="0"]',
      ) ?? [],
    );
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge) {
      event.preventDefault();
      onClose(true);
    }
  }

  function applyTyped() {
    setSubmitted(true);
    if (resolved.ok) {
      onApply({ from: toStored(from, settings), to: toStored(to, settings) });
    }
  }

  function pick(day: Day) {
    // The start is the day's midnight, the end its last second, as typed text.
    if (calendar === "to") {
      setTo(`${dayText(day)} 23:59:59`);
      setCalendar(null);
    } else {
      setFrom(`${dayText(day)} 00:00:00`);
      setCalendar("to");
    }
  }

  async function copy() {
    await clipboard.copy(value);
  }

  // A pasted range is applied like a chosen one, so it joins the recent ranges too.
  async function paste() {
    const range = await clipboard.paste();
    if (range !== null) {
      onApply(range);
    }
  }

  const today = wallOf(now, settings.timeZone);
  const fromTime = resolveTime(normalize(from), now, false, settings);
  const toTime = resolveTime(normalize(to), now, true, settings);
  const dayOf = (ms: number | null): Day | null => {
    if (ms === null) return null;
    const w = wallOf(ms, settings.timeZone);
    return { year: w.year, month: w.month, day: w.day };
  };
  const firstDay = settings.weekStart === "sunday" ? 0 : settings.weekStart === "saturday" ? 6 : 1;

  return createPortal(
    <div
      ref={ref}
      id={id}
      className="time-picker"
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
    >
      <h2 className="visually-hidden" id={titleId}>
        {t("dashboards.time.title")}
      </h2>
      <div className="time-picker__body">
        <section className="time-picker__quick" aria-label={t("dashboards.time.presets")}>
          <label className="visually-hidden" htmlFor={searchId}>
            {t("toolbar.time.search")}
          </label>
          <div className="time-picker__search">
            <Icon name="search" />
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              className="input"
              placeholder={t("toolbar.time.search")}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                // Enter takes the first match.
                const first = presets[0];
                if (event.key === "Enter" && first !== undefined && !isComposingKey(event)) {
                  event.preventDefault();
                  onApply({ from: first.from, to: first.to });
                }
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="live-region" role="status">
            {presets.length === 0 ? (
              <p className="time-picker__empty">{t("toolbar.time.noMatch")}</p>
            ) : null}
          </div>
          {presets.length === 0 ? null : (
            <ul className="time-picker__presets">
              {presets.map((preset) => (
                <li key={`${preset.from}|${preset.to}`}>
                  <button
                    type="button"
                    className="time-picker__preset"
                    aria-pressed={preset === current}
                    onClick={() => onApply({ from: preset.from, to: preset.to })}
                  >
                    {presetLabel(t, preset)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="time-picker__absolute" aria-labelledby={`${titleId}-absolute`}>
          <h3 className="time-picker__heading" id={`${titleId}-absolute`}>
            {t("toolbar.time.absolute")}
          </h3>
          <form
            className="form time-picker__form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              applyTyped();
            }}
          >
            <p className="field__hint" id={hintId}>
              {t("dashboards.time.hint")}
            </p>
            <div className="field">
              <label className="field__label" htmlFor={fromId}>
                {t("dashboards.time.from")}
              </label>
              <div className="time-picker__end">
                <input
                  id={fromId}
                  className="input input--mono"
                  value={from}
                  onChange={(event) => setFrom(event.currentTarget.value)}
                  aria-describedby={hintId}
                  aria-invalid={
                    submitted && !resolved.ok && resolved.error !== "invalidTo" ? true : undefined
                  }
                  spellCheck={false}
                  autoComplete="off"
                />
                <IconButton
                  icon="calendar"
                  label={t("toolbar.calendar.pickStart")}
                  aria-pressed={calendar === "from"}
                  onClick={() => setCalendar((c) => (c === "from" ? null : "from"))}
                />
              </div>
            </div>
            <div className="field">
              <label className="field__label" htmlFor={toId}>
                {t("dashboards.time.to")}
              </label>
              <div className="time-picker__end">
                <input
                  id={toId}
                  className="input input--mono"
                  value={to}
                  onChange={(event) => setTo(event.currentTarget.value)}
                  aria-describedby={hintId}
                  aria-invalid={
                    submitted && !resolved.ok && resolved.error === "invalidTo" ? true : undefined
                  }
                  spellCheck={false}
                  autoComplete="off"
                />
                <IconButton
                  icon="calendar"
                  label={t("toolbar.calendar.pickEnd")}
                  aria-pressed={calendar === "to"}
                  onClick={() => setCalendar((c) => (c === "to" ? null : "to"))}
                />
              </div>
            </div>
            {calendar === null ? null : (
              <Calendar
                key={calendar}
                start={dayOf(fromTime)}
                end={dayOf(toTime)}
                today={{ year: today.year, month: today.month, day: today.day }}
                firstDay={firstDay}
                label={
                  calendar === "from"
                    ? t("toolbar.calendar.pickStart")
                    : t("toolbar.calendar.pickEnd")
                }
                onPick={pick}
              />
            )}
            <p className="time-dialog__resolved" role="status">
              {resolved.ok
                ? t("dashboards.time.resolved", {
                    from: format.format(resolved.range.from),
                    to: format.format(resolved.range.to),
                  })
                : submitted
                  ? problem
                  : ""}
            </p>
            <div className="time-picker__actions">
              <button type="submit" className="button button--primary">
                {t("dashboards.time.apply")}
              </button>
              <IconButton
                icon="copy"
                label={t("toolbar.time.copy")}
                shortcut="time.copy"
                onClick={() => void copy()}
              />
              <IconButton
                icon="paste"
                label={t("toolbar.time.paste")}
                shortcut="time.paste"
                onClick={() => void paste()}
              />
            </div>
          </form>
          {recent.length === 0 ? null : (
            <div className="time-picker__recent">
              <h3 className="time-picker__heading" id={`${titleId}-recent`}>
                {t("toolbar.time.recent")}
              </h3>
              <ul className="time-picker__presets" aria-labelledby={`${titleId}-recent`}>
                {recent.map((range) => (
                  <li key={`${range.from}|${range.to}`}>
                    <button
                      type="button"
                      className="time-picker__preset"
                      onClick={() => onApply(range)}
                    >
                      {rangeLabel(t, language, range, settings.timeZone)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
      <p className="time-picker__zone">
        {t(dashboardZone ? "toolbar.time.zoneDashboard" : "toolbar.time.zone", {
          zone: zoneText(language, settings.timeZone),
        })}
      </p>
    </div>,
    document.body,
  );
}
