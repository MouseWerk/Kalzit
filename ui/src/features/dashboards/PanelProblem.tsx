import { Link } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { tokenPx } from "../../components/menuPlacement";
import { useI18n } from "../../i18n/i18n";
import { isComposingKey } from "../../lib/ime";
import {
  PANEL_ERRORS_ANCHOR,
  PANEL_ERRORS_PAGE,
  type PanelProblem,
  problemsText,
} from "./ui/panelProblems";
import "./dashboards.css";

/** How long the pointer rests on the marker before its details open, and leaves before they go. */
const HOVER_OPEN_MS = 250;
const HOVER_CLOSE_MS = 300;

/**
 * The calm error marker in a panel's header (docs/design/blueprint/Panels.dc.html, frame 3 and
 * decision 5): a warning sign, with "As of 09:41" when the panel still shows its last result, or
 * "Query B missing" when one of several queries failed. Its details open on hover and on click
 * in a small popover: the plain sentence first, the server's own text folded under "Technical
 * details", with Copy, Try again, Inspect and the handbook. The state colour is only in the sign
 * and the word, never on the card.
 */
export function PanelProblemMarker({
  title,
  label,
  summary,
  problems,
  queries,
  onRetry,
  retrying,
  onInspect,
}: {
  /** The panel's title, for the accessible names. */
  title: string;
  /** The word beside the sign ("As of 09:41"); none when the body already says it failed. */
  label: string | null;
  /** The first line of the details. */
  summary: string;
  problems: readonly PanelProblem[];
  /** How many queries the panel ran: with more than one, each problem names its query. */
  queries: number;
  onRetry?: (() => void) | undefined;
  /** The queries are running again: Try again waits. */
  retrying: boolean;
  onInspect?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // Opened by a click or a key stays until closed; opened by hover goes when the pointer leaves.
  const pinned = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLParagraphElement>(null);
  // Opened by a click or a key: the focus moves into the details once they are drawn, so Tab
  // reaches their actions (they are drawn at the end of the page, not after the marker).
  const focusIn = useRef(false);
  const headId = useId();
  const popoverId = useId();
  const [copied, setCopied] = useState<string | null>(null);

  const clearTimer = () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    timer.current = undefined;
  };
  // A hover timer never outlives the marker.
  useEffect(
    () => () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    if (open && focusIn.current) {
      focusIn.current = false;
      headRef.current?.focus();
    }
  }, [open]);

  /** Whether `node` is the marker or inside its details. */
  const inside = (node: EventTarget | null) =>
    node instanceof Node &&
    (popoverRef.current?.contains(node) === true || buttonRef.current?.contains(node) === true);

  function close(focusButton: boolean) {
    clearTimer();
    pinned.current = false;
    setOpen(false);
    setCopied(null);
    if (focusButton) buttonRef.current?.focus();
  }

  // Under the marker, its left edge on the marker's, inside the window; above it when the room
  // below is too short and there is more above.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    const popover = popoverRef.current;
    if (!open || button === null || popover === null) return;
    const box = button.getBoundingClientRect();
    const gutter = tokenPx(popover, "--space-3");
    const gap = tokenPx(popover, "--space-1");
    const viewWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewHeight = window.innerHeight;
    popover.style.removeProperty("--problem-max");
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.max(gutter, Math.min(box.left, viewWidth - gutter - width));
    const below = Math.max(0, viewHeight - box.bottom - gap - gutter);
    const above = Math.max(0, box.top - gap - gutter);
    popover.style.setProperty("--problem-left", `${left}px`);
    if (height <= below || below >= above) {
      popover.style.setProperty("--problem-top", `${box.bottom + gap}px`);
      popover.style.setProperty("--problem-max", `${below}px`);
    } else {
      const shown = Math.min(height, above);
      popover.style.setProperty("--problem-top", `${box.top - gap - shown}px`);
      popover.style.setProperty("--problem-max", `${above}px`);
    }
  });

  // Drawn in the window at its marker: scrolling the page, resizing or a press elsewhere closes
  // it rather than leave it behind.
  useEffect(() => {
    if (!open) return;
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target) === true) {
        return;
      }
      close(false);
    };
    const onPress = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (popoverRef.current?.contains(target) === true ||
          buttonRef.current?.contains(target) === true)
      ) {
        return;
      }
      close(false);
    };
    const onResize = () => close(false);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("pointerdown", onPress);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("pointerdown", onPress);
    };
  });

  function hoverOpen(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    clearTimer();
    if (open) return;
    timer.current = window.setTimeout(() => setOpen(true), HOVER_OPEN_MS);
  }

  function hoverClose(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    clearTimer();
    if (pinned.current) return;
    timer.current = window.setTimeout(() => close(false), HOVER_CLOSE_MS);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open && !isComposingKey(event)) {
      event.stopPropagation();
      close(true);
    }
  }

  // Tab past the last action, or Shift+Tab before the first line, leaves the details: they close
  // and the focus goes back to the marker, so the next Tab goes on through the panel's header.
  function onPopoverKeyDown(event: KeyboardEvent) {
    onKeyDown(event);
    const popover = popoverRef.current;
    if (event.key !== "Tab" || popover === null) return;
    const stops = [
      ...popover.querySelectorAll<HTMLElement>("summary, button:not(:disabled), a[href]"),
    ];
    const last = stops.at(-1);
    const leaving = event.shiftKey
      ? document.activeElement === headRef.current || document.activeElement === stops[0]
      : document.activeElement === last;
    if (leaving) {
      event.preventDefault();
      close(true);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(problemsText(t, problems));
      setCopied(t("dashboards.panelError.copied"));
    } catch {
      setCopied(t("dashboards.panelError.copyFailed"));
    }
  }

  const several = problems.length > 1 || queries > 1;
  const detail = problems.some((problem) => problem.detail !== "");
  // Without the source's words (no read rights on it) there is only the request id: nothing to copy.
  const copyable = detail && !problems.some((problem) => problem.withheld === true);
  // Presses in the popover are its own: they neither start a panel drag nor select the panel.
  const keep = (event: PointerEvent) => {
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
  };

  return (
    <span className="panel-problem__anchor" data-no-image="">
      <button
        ref={buttonRef}
        type="button"
        className="panel-problem__marker"
        aria-label={t("dashboards.panelError.marker", { title })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerEnter={hoverOpen}
        onPointerLeave={hoverClose}
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          // Focus that leaves both the marker and its details closes them.
          if (open && event.relatedTarget !== null && !inside(event.relatedTarget)) close(false);
        }}
        onClick={() => {
          clearTimer();
          if (open && pinned.current) {
            close(false);
            return;
          }
          pinned.current = true;
          if (open) {
            headRef.current?.focus();
          } else {
            focusIn.current = true;
            setOpen(true);
          }
        }}
      >
        <Icon name="alert" size="small" />
        {label === null ? null : (
          <span className="panel-problem__label truncate" title={label}>
            {label}
          </span>
        )}
      </button>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              id={popoverId}
              role="dialog"
              aria-labelledby={headId}
              className="panel-problem"
              onKeyDown={onPopoverKeyDown}
              onPointerDown={keep}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") clearTimer();
              }}
              onPointerLeave={hoverClose}
              onBlur={(event) => {
                // Focus that leaves both the popover and its marker closes it.
                const next = event.relatedTarget;
                if (next !== null && !inside(next)) close(false);
              }}
            >
              <p className="panel-problem__head" id={headId} ref={headRef} tabIndex={-1}>
                <span className="visually-hidden">
                  {t("dashboards.panelError.dialog", { title })}:{" "}
                </span>
                {summary}
              </p>
              <ul className="panel-problem__list">
                {problems.map((problem) => (
                  <li key={problem.refId ?? "request"}>
                    {several && problem.refId !== undefined ? (
                      <span className="panel-problem__ref">
                        {t("dashboards.inspect.query", { refId: problem.refId })}
                      </span>
                    ) : null}
                    <span>{problem.plain}</span>
                  </li>
                ))}
              </ul>
              {detail ? (
                <details className="panel-problem__details">
                  <summary>{t("dashboards.panelError.details")}</summary>
                  <pre className="panel-problem__detail">
                    {problems
                      .filter((problem) => problem.detail !== "")
                      .map((problem) =>
                        several && problem.refId !== undefined
                          ? `${t("dashboards.inspect.query", { refId: problem.refId })}\n${problem.detail}`
                          : problem.detail,
                      )
                      .join("\n\n")}
                  </pre>
                </details>
              ) : null}
              <div className="panel-problem__actions">
                {onRetry === undefined ? null : (
                  <button
                    type="button"
                    className="button button--secondary button--small"
                    disabled={retrying}
                    onClick={() => {
                      close(true);
                      onRetry();
                    }}
                  >
                    {t("common.retry")}
                  </button>
                )}
                {onInspect === undefined ? null : (
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    onClick={() => {
                      close(false);
                      onInspect();
                    }}
                  >
                    {t("dashboards.panel.inspect")}
                  </button>
                )}
                {copyable ? (
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    onClick={() => void copy()}
                  >
                    <Icon name="copy" size="small" />
                    {t("dashboards.panelError.copy")}
                  </button>
                ) : null}
                <Link
                  className="panel-problem__help"
                  to="/handbook/$page"
                  params={{ page: PANEL_ERRORS_PAGE }}
                  hash={PANEL_ERRORS_ANCHOR}
                  onClick={() => close(false)}
                >
                  {t("dashboards.panelError.handbook")}
                </Link>
              </div>
              <p className="panel-problem__copied" role="status">
                {copied}
              </p>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

/**
 * A panel whose queries failed and that has no earlier result to show (frame 3, "Fehler"): the
 * sign, one sentence heading, one plain sentence, Try again and Inspect, quiet and centred in the
 * body. The server's own words are in the header marker's details and under Inspect.
 */
export function PanelFailed({
  problems,
  onRetry,
  retrying,
  onInspect,
}: {
  problems: readonly PanelProblem[];
  onRetry?: (() => void) | undefined;
  retrying: boolean;
  onInspect?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const [first] = problems;
  const text =
    problems.length > 1
      ? t("dashboards.panelError.manyFailed", { count: String(problems.length) })
      : (first?.plain ?? "");
  return (
    <div className="panel-state" role="status">
      <Icon name="alert" />
      <p className="panel-state__title">{t("dashboards.panelError.title")}</p>
      {text === "" ? null : <p className="panel-state__text">{text}</p>}
      {onRetry === undefined && onInspect === undefined ? null : (
        <div className="panel-state__actions" data-no-image="">
          {onRetry === undefined ? null : (
            <button
              type="button"
              className="button button--secondary button--small"
              onClick={onRetry}
              disabled={retrying}
            >
              {t("common.retry")}
            </button>
          )}
          {onInspect === undefined ? null : (
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={onInspect}
            >
              {t("dashboards.panel.inspect")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
