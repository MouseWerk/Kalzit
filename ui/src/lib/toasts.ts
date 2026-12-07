import { useSyncExternalStore } from "react";
import { isSessionEnding } from "../api/client";

/**
 * The app's notifications for saved, failed and undo messages. A confirmation replaces the one
 * before it. A toast that offers Undo has a slot of its own, so a later plain confirmation never
 * takes away an Undo that is still pending (only a newer Undo replaces it, as the last change is
 * what can be undone). Errors have a slot of their own too: a later confirmation never hides an
 * error nobody has read yet. The `Toaster` in the app shell shows all three; anything may call
 * `showToast`.
 */
export interface Toast {
  /** Changes with every toast, so the region announces a repeated message again. */
  id: number;
  message: string;
  /** Offered as "Undo"; the change it reverts is already saved. */
  undo?: (() => void) | undefined;
  /** An error is announced assertively, drawn with the danger tint and stays until dismissed. */
  error?: boolean | undefined;
  /**
   * `info` for a message that reports no success ("Back kept your input"): the info icon instead
   * of the check. Errors ignore it.
   */
  tone?: "info" | undefined;
  /** A way on from the message ("Show in the list"), offered as a button. */
  action?: { label: string; run: () => void } | undefined;
}

export type ToastInput = Omit<Toast, "id">;

export interface Toasts {
  confirmation: Toast | null;
  /** The pending Undo, kept apart from the confirmations. */
  undo: Toast | null;
  error: Toast | null;
}

/**
 * How long a confirmation stays (board Toast.dc.html, D5); paused while the pointer or focus is
 * on it and while the window is hidden.
 */
export const TOAST_MS = 6000;
/** Longer when it offers Undo or another action, so there is time to reach the button. */
export const UNDO_TOAST_MS = 10_000;

let current: Toasts = { confirmation: null, undo: null, error: null };
let nextId = 1;
const listeners = new Set<() => void>();

function set(next: Toasts): void {
  current = next;
  for (const listener of listeners) {
    listener();
  }
}

/** Shows a toast in its slot (errors and confirmations apart) and answers its id. */
export function showToast(input: ToastInput): number {
  const id = nextId++;
  const toast = { ...input, id };
  if (input.error === true && isSessionEnding()) {
    // A change cancelled because the session ends has not failed; nobody is left to tell.
    return id;
  }
  if (input.error === true) {
    set({ ...current, error: toast });
  } else if (input.undo !== undefined) {
    set({ ...current, undo: toast });
  } else {
    set({ ...current, confirmation: toast });
  }
  return id;
}

export function showErrorToast(message: string): number {
  return showToast({ message, error: true });
}

/** Dismisses the toast with `id` (a timer of an older toast does nothing), or every toast. */
export function dismissToast(id?: number): void {
  const next = {
    confirmation: id === undefined || current.confirmation?.id === id ? null : current.confirmation,
    undo: id === undefined || current.undo?.id === id ? null : current.undo,
    error: id === undefined || current.error?.id === id ? null : current.error,
  };
  if (
    next.confirmation !== current.confirmation ||
    next.undo !== current.undo ||
    next.error !== current.error
  ) {
    set(next);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): Toasts {
  return current;
}

export function useToasts(): Toasts {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
