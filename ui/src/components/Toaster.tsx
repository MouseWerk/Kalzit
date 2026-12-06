import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "../i18n/i18n";
import { useEscapeLayer } from "../lib/layers";
import { dismissToast, TOAST_MS, type Toast, UNDO_TOAST_MS, useToasts } from "../lib/toasts";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

/**
 * The one notification region of the app, at the bottom of the content area (board
 * Toast.dc.html). Both live regions stay mounted, because screen readers only announce changes
 * inside a region that already existed: confirmations go to the polite one ("Notifications"),
 * errors to the assertive one ("Errors"). A confirmation leaves on its own after a while, but
 * never while the pointer or keyboard focus is on it or the window is hidden; an error stays until
 * it is dismissed, and a later confirmation does not replace it. A toast with Undo sits in its own
 * slot, so a plain confirmation never takes it away, and F6 reaches it from the keyboard (the live
 * region says so). Escape dismisses the toast that holds the focus.
 */
export function Toaster() {
  const { t } = useI18n();
  const { confirmation, undo, error } = useToasts();
  return (
    <div className="toaster">
      <div
        role="alert"
        aria-atomic="true"
        aria-label={t("shell.toast.errors")}
        className="toaster__region"
      >
        {error === null ? null : <ToastBody key={error.id} toast={error} />}
      </div>
      <div
        role="status"
        aria-atomic="true"
        aria-label={t("shell.toast.region")}
        className="toaster__region"
      >
        {undo === null ? null : <ToastBody key={undo.id} toast={undo} />}
        {confirmation === null ? null : <ToastBody key={confirmation.id} toast={confirmation} />}
      </div>
    </div>
  );
}

/** What is left of a toast's time when a hold ends, at the least, so it does not vanish at once. */
export const TOAST_REST_MS = 2000;

/** How long a toast stays without anyone holding it. */
export function toastDuration(toast: Toast): number {
  return toast.undo === undefined && toast.action === undefined ? TOAST_MS : UNDO_TOAST_MS;
}

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** Whether the window is hidden (another tab, minimized): nobody can read a toast then. */
function usePageHidden(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState === "hidden",
    () => false,
  );
}

/** The exit motion's length (`--duration-fast`; 0 with reduced motion and where CSS is missing). */
function exitMs(element: HTMLElement | null): number {
  if (element === null) {
    return 0;
  }
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue("--duration-fast"));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function ToastBody({ toast }: { toast: Toast }) {
  const { t } = useI18n();
  // Held while the pointer is over it, focus is inside or the window is hidden.
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const pageHidden = usePageHidden();
  const held = pointer || focus || pageHidden;
  // Set while the exit motion plays; the toast leaves its slot after it.
  const [leaving, setLeaving] = useState(false);
  // The time still to wait: a hold pauses it, and it goes on from there.
  const remaining = useRef(toastDuration(toast));
  // Where focus was before it came into the toast, to go back there when the toast closes.
  const returnTo = useRef<HTMLElement | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const exitTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  /** Closes the toast; focus that was in it returns to where it came from, or to the content. */
  function close(then?: () => void) {
    if (leaving) {
      return;
    }
    const hadFocus =
      document.activeElement instanceof Node && ref.current?.contains(document.activeElement);
    const back = returnTo.current;
    then?.();
    if (hadFocus === true) {
      const target =
        back?.isConnected === true ? back : document.querySelector<HTMLElement>("main#main");
      target?.focus();
    }
    const ms = exitMs(ref.current);
    if (ms === 0) {
      dismissToast(toast.id);
      return;
    }
    setLeaving(true);
    exitTimer.current = window.setTimeout(() => dismissToast(toast.id), ms);
  }

  const expire = useEffectEvent(() => close());
  useEffect(() => {
    if (toast.error === true || held || leaving) {
      return;
    }
    const started = Date.now();
    const timer = window.setTimeout(expire, remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(TOAST_REST_MS, remaining.current - (Date.now() - started));
    };
  }, [toast, held, leaving]);

  // Escape dismisses the toast that holds the focus, before any dialog or menu underneath.
  useEscapeLayer(focus && !leaving, () => close(), { blocking: false });

  const kind = toast.error === true ? "error" : toast.tone === "info" ? "info" : "success";
  const hasActions = toast.action !== undefined || toast.undo !== undefined;
  return (
    // Pointer and focus only hold the toast while someone reads or reaches it; its buttons act.
    // biome-ignore lint/a11y/noStaticElementInteractions: holding the timer is not an interaction.
    <div
      ref={ref}
      data-undo={toast.undo === undefined ? undefined : ""}
      data-kind={kind}
      data-leaving={leaving ? "" : undefined}
      inert={leaving}
      className={kind === "error" ? "toast toast--error" : "toast"}
      onPointerEnter={() => setPointer(true)}
      onPointerLeave={() => setPointer(false)}
      onFocus={(event) => {
        setFocus(true);
        if (
          event.relatedTarget instanceof HTMLElement &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          returnTo.current = event.relatedTarget;
        }
      }}
      onBlur={(event) => {
        if (
          !(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          )
        ) {
          setFocus(false);
        }
      }}
    >
      <span className="toast__icon">
        <Icon name={kind === "error" ? "alert" : kind === "info" ? "info" : "check"} play />
      </span>
      <div className="toast__body">
        <div className="toast__text">{toast.message}</div>
        {toast.undo === undefined ? null : (
          <span className="visually-hidden">{t("shell.toast.undoHint")}</span>
        )}
        {hasActions ? (
          <div className="toast__actions">
            {toast.action === undefined ? null : (
              <Button variant="ghost" size="small" onClick={() => close(toast.action?.run)}>
                {toast.action.label}
              </Button>
            )}
            {toast.undo === undefined ? null : (
              <Button variant="ghost" size="small" onClick={() => close(toast.undo)}>
                {t("common.undo")}
              </Button>
            )}
          </div>
        ) : null}
      </div>
      <IconButton
        icon="close"
        label={t("common.dismiss")}
        className="toast__close"
        onClick={() => close()}
      />
    </div>
  );
}
