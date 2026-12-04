import {
  type FormEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n";
import { useEscapeLayer } from "../lib/layers";
import { showToast } from "../lib/toasts";
import { useBackGuard, useTypedInput } from "../lib/useBackGuard";
import { shortcutText } from "../shortcuts/registry";
import { Button } from "./Button";
import { FormAlert } from "./FormAlert";
import { IconButton } from "./IconButton";

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** What Tab reaches in `root`: not disabled, and not inside a hidden or inert part (a tab panel). */
function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.closest("[hidden], [inert]") === null,
  );
}

/** 32rem for a question or a short form, 44rem for a longer form, 72rem for a workspace. */
export type DialogSize = "small" | "medium" | "large";

export interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Shown when true; a dialog that is only mounted while open leaves it out. */
  open?: boolean;
  /**
   * Buttons at the bottom, in their own bar. A form in the body puts its submit button here with
   * `form={formId}`, so the buttons stay in the bar.
   */
  footer?: ReactNode;
  size?: DialogSize;
  /**
   * What receives focus on open. Otherwise the first element with `data-autofocus`, else the
   * first control in the body or the footer; the close button only when there is nothing else.
   */
  initialFocus?: RefObject<HTMLElement | null> | undefined;
  /** The id of the element that describes the dialog (read after the title); a confirmation's text. */
  describedBy?: string | undefined;
  /** A question that interrupts (`alertdialog`): its text is read at once, with the title. */
  alert?: boolean;
  /**
   * Whether the Back button and Escape hold typed input (and Back closes the dialog instead of
   * leaving the page). Off for the dialogs a router blocker opens to ask about leaving.
   */
  backGuard?: boolean;
  /** Off for a dialog whose own close handler asks about unsaved changes (Escape reaches it). */
  escapeKeepsInput?: boolean;
  /**
   * Makes body and footer one form: a submit button in the footer submits it, Enter in a field
   * too. The handler gets the event and calls `preventDefault` itself.
   */
  onSubmit?: ((event: FormEvent<HTMLFormElement>) => void) | undefined;
  /** Extra class on the dialog box, for the content's own layout. */
  className?: string | undefined;
}

/**
 * A modal dialog: a title line with the close button, the body, and the buttons in a bar at the
 * bottom. Escape closes it (only when it is the topmost layer), Tab stays inside, and focus
 * returns to where it was when the dialog opened. Escape and the Back button keep what was typed
 * (and say so); Cancel and the close button discard it.
 */
export function Dialog({
  title,
  onClose,
  children,
  open = true,
  footer,
  size = "small",
  initialFocus,
  describedBy,
  alert = false,
  backGuard = true,
  escapeKeepsInput = true,
  onSubmit,
  className,
}: DialogProps) {
  const { t, language } = useI18n();
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const typed = useTypedInput();
  const keep = () =>
    showToast({
      message: t("common.dialog.backKept", { keys: shortcutText("layer.close", language) }),
    });

  useEscapeLayer(open, () => (backGuard && escapeKeepsInput && typed.has() ? keep() : onClose()));
  // The Back button closes the dialog (or keeps typed input) rather than leaving the page.
  useBackGuard(open && backGuard, { onClose, hasInput: typed.has, onKept: keep });

  const initial = initialFocus;
  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    typed.reset();
    const dialog = ref.current;
    if (dialog !== null) {
      const body = dialog.querySelector(".dialog__body");
      const bar = dialog.querySelector(".dialog__footer");
      const target =
        initial?.current ??
        dialog.querySelector<HTMLElement>("[data-autofocus]") ??
        (body === null ? undefined : focusables(body)[0]) ??
        (bar === null ? undefined : focusables(bar)[0]) ??
        focusables(dialog)[0] ??
        dialog;
      target.focus();
    }
    return () => {
      // Only if it still exists: the row that opened a delete dialog may be gone afterwards.
      if (opener?.isConnected === true) {
        opener.focus();
      }
    };
  }, [open, initial, typed.reset]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab" || ref.current === null) {
      return;
    }
    const items = focusables(ref.current);
    const first = items[0];
    const last = items.at(-1);
    if (first === undefined || last === undefined) {
      event.preventDefault();
      return;
    }
    // Focus on the dialog itself (after a click on its background) counts as before the first.
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === ref.current)
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!open) {
    return null;
  }
  const classes = ["dialog", `dialog--${size}`, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  return createPortal(
    <div className="dialog-backdrop">
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: both roles are dialogs and take aria-modal */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a dialog in either role, which keeps Tab inside */}
      <div
        ref={ref}
        className={classes}
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onInput={typed.onInput}
      >
        <div className="dialog__header">
          <h2 className="dialog__title" id={titleId}>
            {title}
          </h2>
          <IconButton
            icon="close"
            label={t("common.dialog.close")}
            className="dialog__close"
            onClick={onClose}
          />
        </div>
        {onSubmit === undefined ? (
          <>
            <div className="dialog__body">{children}</div>
            {footer === undefined ? null : <div className="dialog__footer">{footer}</div>}
          </>
        ) : (
          // The dialog checks its fields itself and says what is wrong at each field.
          <form className="dialog__form" noValidate onSubmit={onSubmit}>
            <div className="dialog__body">{children}</div>
            {footer === undefined ? null : <div className="dialog__footer">{footer}</div>}
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Muted text in a dialog: the question of a confirmation, a short explanation. */
export function DialogText({
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "className"> & { children?: ReactNode }) {
  return (
    <div className="dialog__text" {...rest}>
      {children}
    </div>
  );
}

/**
 * The buttons of one step inside the body, for a step that brings its own (confirming the
 * password before the real form): at the end of the line, as in the footer. A dialog's own
 * buttons go in its `footer`.
 */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="dialog__actions">{children}</div>;
}

export interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  open?: boolean;
  busy?: boolean;
  /** An error from the last attempt, shown above the buttons. */
  error?: ReactNode;
  /** Asks as an `alertdialog`, for what cannot be taken back (revoking a link). */
  alert?: boolean;
  /** Off for a dialog a router blocker opens: Back must reach the blocker, not this dialog. */
  backGuard?: boolean;
  /** The safe way out ("Stay"); "Cancel" when left out. */
  cancelLabel?: string | undefined;
  /** A third way, after the confirmation: the constructive one ("Save"), as the main button. */
  primary?: { label: string; onClick: () => void } | undefined;
}

/**
 * Asks before something that cannot be undone. Focus starts on Cancel, so Enter does not
 * confirm; while busy the confirmation answers no clicks.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
  open = true,
  busy = false,
  error,
  alert = false,
  backGuard = true,
  cancelLabel,
  primary,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const textId = useId();
  const empty = error === undefined || error === null || error === false || error === "";
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onCancel}
      describedBy={textId}
      alert={alert}
      backGuard={backGuard}
      footer={
        <>
          <Button onClick={onCancel} data-autofocus>
            {cancelLabel ?? t("common.dialog.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={() => {
              if (!busy) {
                onConfirm();
              }
            }}
          >
            {confirmLabel}
          </Button>
          {primary === undefined ? null : (
            <Button
              variant="primary"
              loading={busy}
              onClick={() => {
                if (!busy) {
                  primary.onClick();
                }
              }}
            >
              {primary.label}
            </Button>
          )}
        </>
      }
    >
      <DialogText id={textId}>{children}</DialogText>
      <FormAlert>{empty ? null : error}</FormAlert>
    </Dialog>
  );
}
