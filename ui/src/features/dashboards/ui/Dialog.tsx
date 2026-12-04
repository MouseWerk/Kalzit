import type { ReactNode } from "react";
import { ConfirmDialog as KitConfirmDialog, Dialog as KitDialog } from "../../../components/Dialog";
import "./shared.css";

/*
 * The dashboards' names for the kit dialog (components/Dialog.tsx): one look and one behaviour
 * for every dialog. New code imports the kit directly.
 */

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons at the bottom; the first element with `data-autofocus` receives focus on open. */
  actions?: ReactNode;
  size?: "small" | "large";
  /** The id of the element that describes the dialog (read after the title); a confirmation's text. */
  describedBy?: string;
  /**
   * Whether the Back button and Escape hold typed input (and Back closes the dialog instead of
   * leaving the page). Off for the dialogs a router blocker opens to ask about leaving.
   */
  backGuard?: boolean;
  /** Off for a dialog whose own close handler asks about unsaved changes (Escape reaches it). */
  escapeKeepsInput?: boolean;
  /** A question that interrupts (`alertdialog`): its text is read at once, with the title. */
  alert?: boolean;
  /** Extra class on the dialog box, for the content's own layout (a width of its own). */
  className?: string;
}

export function Dialog({ actions, ...rest }: DialogProps) {
  return <KitDialog {...rest} footer={actions} />;
}

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  /** Error text from a failed attempt, shown inside the dialog. */
  error?: string | undefined;
  /** Off for a dialog a router blocker opens: Back must reach the blocker, not this dialog. */
  backGuard?: boolean;
  /** The safe way out ("Stay"); "Cancel" when left out. */
  cancelLabel?: string | undefined;
  /** Asks as an `alertdialog`, for what cannot be taken back (revoking a link). */
  alert?: boolean;
  /** A third way, after the confirmation: the constructive one ("Save"), as the main button. */
  primary?: { label: string; onClick: () => void } | undefined;
}

/** Confirmation for a destructive action. Focus starts on Cancel, so Enter does not confirm. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  return <KitConfirmDialog {...props} />;
}
