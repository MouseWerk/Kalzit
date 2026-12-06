import type { FormEvent, ReactNode, RefObject } from "react";
import { ConfirmDialog as KitConfirmDialog, Dialog as KitDialog } from "../../../components/Dialog";
// Dialogs and the popover are used outside the administration too (stream areas); their content
// uses the administration's classes.
import "../admin.css";

/*
 * The administration's names for the kit dialog (components/Dialog.tsx): one look and one
 * behaviour for every dialog. New code imports the kit directly.
 */

export interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons at the bottom; the dialog adds nothing on its own. */
  footer?: ReactNode;
  /** What receives focus on open; the first control otherwise. */
  initialFocus?: RefObject<HTMLElement | null>;
  wide?: boolean;
  /** The id of the element that describes the dialog (read after the title); a confirmation's text. */
  describedBy?: string;
  /** `alertdialog` for a question that interrupts (declining, removing); else `dialog`. */
  role?: "dialog" | "alertdialog";
  /**
   * Makes body and footer one form: the submit button in the footer submits it, Enter in a field
   * too. The handler calls `preventDefault` itself.
   */
  onSubmit?: ((event: FormEvent<HTMLFormElement>) => void) | undefined;
}

export { DialogText } from "../../../components/Dialog";

export function Dialog({ wide = false, role = "dialog", ...rest }: DialogProps) {
  return <KitDialog {...rest} size={wide ? "medium" : "small"} alert={role === "alertdialog"} />;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  busy?: boolean;
  /** An error from the last attempt, shown above the buttons. */
  error?: ReactNode;
  /** Announces the question as an alert (`role="alertdialog"`). */
  alert?: boolean;
  /** The confirmation cannot be given yet (`error` says why). */
  confirmBlocked?: boolean;
}

/**
 * Asks before something that cannot be undone. Focus starts on Cancel, so Enter does not delete.
 */
export function ConfirmDialog({ onClose, ...rest }: ConfirmDialogProps) {
  return <KitConfirmDialog {...rest} onCancel={onClose} />;
}
