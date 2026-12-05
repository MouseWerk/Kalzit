import { errorReason } from "../../../features/datasources/reasons";
import type { MessageKey, Translate } from "../../../i18n/i18n";

/** The refusals of explorations in this area's words (docs/api/explorations.md, "Reasons"). */
const REASONS: Record<string, MessageKey> = {
  "exploration.notes_limit": "graphCanvas.exploration.reason.notesLimit",
  "exploration.note_too_long": "graphCanvas.exploration.reason.noteTooLong",
  "exploration.note_empty": "graphCanvas.exploration.reason.noteEmpty",
  "exploration.note_author": "graphCanvas.exploration.reason.noteAuthor",
  "exploration.snapshots_limit": "graphCanvas.exploration.reason.snapshotsLimit",
  "exploration.snapshot_too_large": "graphCanvas.exploration.reason.snapshotTooLarge",
  "exploration.snapshot_failed": "graphCanvas.exploration.reason.snapshotFailed",
  "exploration.snapshot_not_yours": "graphCanvas.exploration.reason.snapshotNotYours",
};

/** The text of an exploration's refusal, or undefined for any other error. */
export function explorationError(t: Translate, error: unknown): string | undefined {
  const reason = errorReason(error);
  const key = reason === undefined ? undefined : REASONS[reason.reason];
  if (key === undefined) return undefined;
  const params = reason?.params ?? {};
  return t(key, { max: params.max ?? "", size: params.size ?? "" });
}
