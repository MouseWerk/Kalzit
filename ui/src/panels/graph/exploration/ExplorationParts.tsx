import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { isApiError } from "../../../api/client";
import type { GraphSet } from "../../../api/generated/shapes";
import { Button } from "../../../components/Button";
import { Dialog } from "../../../components/Dialog";
import { Field, Input, NativeSelect, Textarea } from "../../../components/Field";
import { Notice } from "../../../components/Notice";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../../components/ToolbarMenu";
import { errorMessage } from "../../../features/dashboards/ui/errors";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { showErrorToast, showToast } from "../../../lib/toasts";
import type { ExplorationHost, ShownExploration } from "../../host";
import { nodeCaption } from "../adapter";
import type { GraphModel, ModelNode } from "../model";
import { DIFF, type DiffOutcome } from "../timebar/diff";
import {
  createNote,
  deleteNote,
  fetchNotes,
  fetchSnapshot,
  fetchSnapshots,
  type Note,
  type NoteNode,
  notesKey,
  readNote,
  snapshotsKey,
  updateNote,
} from "./api";
import { useNoteDrafts } from "./drafts";
import { explorationError as reasonText } from "./errors";
import { type Exploration, keyValue, type NodeRef, noteMatches, noteNodeOf } from "./model";
import type { ReplayState } from "./useExploration";
import "../graph.css";
import "../../../features/dashboards/ui/shared.css";
import "./exploration.css";
import { dateTimeFormat } from "../../../lib/regionalFormat";

/*
 * The exploration's parts on the graph panel (board Graph084, frames 11 to 17): the menu
 * "Erkundung", the notices while the stored steps run and about what was not found again, the
 * notes in the node sheet, the snapshot and the difference to one. They load after the panel
 * drew (pieces.ts), with the canvas texts.
 */

/** Longest note when the server's limit is unknown (`graph.max_note_chars`'s default). */
export const DEFAULT_MAX_NOTE_CHARS = 2000;
/** A deleted note can be brought back this long; only then is it deleted on the server. */
export const NOTE_UNDO_MS = 10_000;

/** The text of an exploration's refusal; other errors as everywhere. */
export function explorationError(t: Translate, error: unknown): string {
  return reasonText(t, error) ?? errorMessage(t, error);
}

// ---- the menu ----

export interface ExplorationMenuProps {
  host: ExplorationHost;
  onNotes: () => void;
  /** "Teilen…" (frame 14) at the tab that was chosen. */
  onShare: (tab: "org" | "snapshot") => void;
  onDifference: () => void;
}

/** "Erkundung" in the panel's toolbar (frame 11): save, save as, share, notes, snapshot, difference. */
export function ExplorationMenu({ host, onNotes, onShare, onDifference }: ExplorationMenuProps) {
  const { t } = useI18n();
  const saved = host.analysisId;
  const notes =
    useQuery({
      queryKey: notesKey(host.orgId, saved ?? ""),
      queryFn: ({ signal }) => fetchNotes(host.orgId, saved as string, signal),
      enabled: saved !== null,
    }).data?.length ?? 0;
  const entries: ToolbarMenuEntry[] = [
    {
      kind: "heading",
      key: "heading",
      label:
        host.title === null
          ? t("graphCanvas.exploration.menu.unsaved")
          : t("graphCanvas.exploration.menu.heading", { title: host.title }),
    },
  ];
  if (host.save !== undefined) {
    entries.push({
      key: "save",
      label: t("graphCanvas.exploration.menu.save"),
      icon: "save",
      onSelect: host.save,
      shortcut: "explore.save",
    });
  }
  if (host.saveAs !== undefined && saved !== null) {
    entries.push({
      key: "saveAs",
      label: t("graphCanvas.exploration.menu.saveAs"),
      onSelect: host.saveAs,
    });
  }
  if (saved !== null) {
    entries.push({ kind: "separator", key: "sep" });
    entries.push({
      key: "share",
      label: t("graphCanvas.exploration.menu.share"),
      icon: "share",
      onSelect: () => onShare("org"),
    });
    entries.push({
      key: "notes",
      label: t("graphCanvas.exploration.menu.notes", { count: notes }),
      onSelect: onNotes,
    });
    entries.push({
      key: "snapshot",
      label: t("graphCanvas.exploration.menu.snapshot"),
      onSelect: () => onShare("snapshot"),
    });
    entries.push({
      key: "difference",
      label: t("graphCanvas.exploration.menu.difference"),
      onSelect: onDifference,
    });
  }
  return (
    <ToolbarMenu
      label={t("graphCanvas.exploration.menu.label")}
      icon="save"
      text={t("graphCanvas.exploration.menu.button")}
      entries={entries}
    />
  );
}

// ---- notices ----

function refText(t: Translate, exploration: Exploration, ref: NodeRef): string {
  const key = exploration.keys[ref.label] ?? null;
  const name = ref.caption ?? ref.id;
  return key === null
    ? t("graphCanvas.exploration.missing.byId", { name })
    : t("graphCanvas.exploration.missing.byKey", { name, key, value: String(ref.value ?? "") });
}

export interface ExplorationNoticesProps {
  exploration: Exploration;
  replay: ReplayState;
  onCancel: () => void;
  onRetry: () => void;
  /** Takes the placeholders of the missing nodes away; absent while none is drawn. */
  onClearPlaceholders?: (() => void) | undefined;
}

/** While the stored steps run, the steps that failed, and the nodes not found again (frames 12, 13). */
export function ExplorationNotices({
  exploration,
  replay,
  onCancel,
  onRetry,
  onClearPlaceholders,
}: ExplorationNoticesProps) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const failed = replay.troubles.filter((trouble) => trouble.why === "failed");
  const lost = [...replay.missing, ...replay.ambiguous];
  if (replay.blocked !== null) {
    return (
      <div className="exploration-notices" role="status">
        <Notice tone="danger">
          {replay.blocked === "gone"
            ? t("graphCanvas.exploration.replay.gone")
            : t("graphCanvas.exploration.replay.rights")}
        </Notice>
      </div>
    );
  }
  return (
    <div className="exploration-notices" role="status">
      {replay.running ? (
        <Notice
          actions={
            <Button variant="ghost" size="small" onClick={onCancel}>
              {t("graphCanvas.exploration.replay.cancel")}
            </Button>
          }
        >
          {t("graphCanvas.exploration.replay.running", {
            step: number.format(Math.min(replay.done + 1, replay.total)),
            total: number.format(replay.total),
          })}
        </Notice>
      ) : null}
      {!replay.running && failed.length > 0 ? (
        <Notice
          tone="danger"
          actions={
            <Button variant="ghost" size="small" onClick={onRetry}>
              {t("graphCanvas.exploration.replay.retry")}
            </Button>
          }
        >
          {t("graphCanvas.exploration.replay.failed", {
            steps: failed.map((f) => number.format(f.index + 1)).join(", "),
            total: number.format(exploration.steps.length),
          })}
        </Notice>
      ) : null}
      {!replay.running && lost.length > 0 ? (
        <Notice
          actions={
            onClearPlaceholders === undefined ? undefined : (
              <Button variant="ghost" size="small" onClick={onClearPlaceholders}>
                {t("graphCanvas.exploration.missing.clear")}
              </Button>
            )
          }
        >
          {t("graphCanvas.exploration.missing.lead", {
            count: number.format(lost.length),
            total: number.format(exploration.nodes.length),
          })}{" "}
          {lost.map((ref) => refText(t, exploration, ref)).join(", ")}.{" "}
          {replay.ambiguous.length > 0 ? `${t("graphCanvas.exploration.missing.ambiguous")} ` : ""}
          {t("graphCanvas.exploration.missing.kept")}
        </Notice>
      ) : null}
    </div>
  );
}

// ---- notes ----

export interface NotesSourceProps {
  host: ExplorationHost;
  exploration: Exploration | null;
  nodes: readonly ModelNode[];
  /** Per model node id, its notes' texts, first written first. */
  onNotes: (byNode: ReadonlyMap<string, readonly string[]>) => void;
}

/**
 * The notes on the drawn nodes for their marks and the table's column (frames 16 and 17): a saved
 * exploration's from the server, before the first save this tab's drafts. When the exploration is
 * saved for the first time, the drafts whose node is drawn are written to it.
 */
export function NotesSource({ host, exploration, nodes, onNotes }: NotesSourceProps) {
  const client = useQueryClient();
  const { orgId, analysisId } = host;
  const saved = useQuery({
    queryKey: notesKey(orgId, analysisId ?? ""),
    queryFn: ({ signal }) => fetchNotes(orgId, analysisId ?? "", signal),
    enabled: analysisId !== null,
  });
  const drafts = useNoteDrafts(orgId);
  const draftsOn = analysisId === null && host.save !== undefined;
  const byNode = useMemo(() => {
    const out = new Map<string, string[]>();
    const add = (id: string, text: string) => out.set(id, [...(out.get(id) ?? []), text]);
    if (analysisId === null) {
      if (draftsOn) for (const draft of drafts.list) add(draft.nodeId, draft.text);
      return out;
    }
    const notes = saved.data ?? [];
    if (notes.length === 0) return out;
    for (const node of nodes) {
      for (const note of notes) if (noteMatches(note.node, node)) add(node.id, note.text);
    }
    return out;
  }, [analysisId, draftsOn, drafts.list, saved.data, nodes]);
  useEffect(() => onNotes(byNode), [byNode, onNotes]);

  // Only on the first save from this screen: an exploration opened saved takes no drafts.
  const before = useRef(analysisId);
  const write = useEffectEvent((id: string) => {
    const writes = drafts.list.flatMap((draft) => {
      const node = nodes.find((n) => n.id === draft.nodeId);
      if (node === undefined) return [];
      drafts.remove(draft.id);
      return [createNote(orgId, id, noteNodeOf(exploration, node), draft.text)];
    });
    if (writes.length === 0) return;
    void Promise.allSettled(writes).then(() =>
      client.invalidateQueries({ queryKey: notesKey(orgId, id) }),
    );
  });
  useEffect(() => {
    const was = before.current;
    before.current = analysisId;
    if (was === null && analysisId !== null) write(analysisId);
  }, [analysisId]);
  return null;
}

export interface NodeNotesProps {
  /** The exploration open; absent on a public page, where the notes come with the answer. */
  host: ExplorationHost | undefined;
  exploration: Exploration | null;
  node: ModelNode;
  /** The person, so only their own notes can be changed. */
  userId: string | undefined;
  maxChars: number;
  /** Focuses the field to write ("Notiz" on the selection, the menu or the key). */
  focusKey: number;
  /** A public page's notes (no authors). */
  shown: ShownExploration["notes"] | undefined;
}

/**
 * The notes of a node in the node sheet (frames 16, 17): read by everyone who reads the
 * exploration, written with the right to edit it; before the first save as drafts in this tab;
 * on a public page as given along, without names.
 */
export function NodeNotes(props: NodeNotesProps) {
  const { host, shown, node } = props;
  if (host === undefined) {
    const list = (shown ?? []).filter((note) => note.nodeId === node.id);
    return list.length === 0 ? null : <PublicNodeNotes notes={list} />;
  }
  if (host.analysisId === null) return <DraftNotes {...props} host={host} />;
  return <SavedNotes {...props} host={host} analysisId={host.analysisId} />;
}

function PublicNodeNotes({ notes }: { notes: NonNullable<ShownExploration["notes"]> }) {
  const { t, dateLocale } = useI18n();
  const id = useId();
  const date = dateTimeFormat(dateLocale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <section className="exploration-notes" aria-labelledby={`${id}-title`}>
      <h4 className="graph-sheet__heading" id={`${id}-title`}>
        {t("graphCanvas.exploration.notes.title", { count: notes.length })}
      </h4>
      <ul className="exploration-notes__list">
        {notes.map((note) => (
          <li key={`${note.createdAt}:${note.text}`} className="exploration-note">
            <p className="exploration-note__meta">
              {date.format(note.createdAt)}
              {note.updatedAt === null
                ? ""
                : ` · ${t("graphCanvas.exploration.notes.edited", { at: date.format(note.updatedAt) })}`}
            </p>
            <p className="exploration-note__text">{note.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The last request to focus a note field that was handled (a time stamp). */
let focusHandled = 0;

/** The field to write a note, with its count and the limit (frame 17, "Zu lang"). */
function NoteField({
  label,
  text,
  onText,
  maxChars,
  error,
  focusKey,
  field,
}: {
  label: string;
  text: string;
  onText: (text: string) => void;
  maxChars: number;
  error: string | null;
  focusKey: number;
  field: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const { t, language } = useI18n();
  const chars = [...text].length;
  useEffect(() => {
    // Once per request: a field that mounts later does not take the focus again.
    if (focusKey <= focusHandled) return;
    focusHandled = focusKey;
    field.current?.focus();
  }, [focusKey, field]);
  return (
    <Field
      label={label}
      hint={t("graphCanvas.exploration.notes.count", {
        count: new Intl.NumberFormat(language).format(chars),
        max: new Intl.NumberFormat(language).format(maxChars),
      })}
      error={error ?? (chars > maxChars ? t("graphCanvas.exploration.notes.tooLong") : undefined)}
    >
      <Textarea
        ref={field}
        rows={3}
        value={text}
        onChange={(event) => onText(event.currentTarget.value)}
      />
    </Field>
  );
}

/** Before the first save: drafts in this tab, written with "Erkundung speichern" (frame 17). */
function DraftNotes({
  host,
  node,
  maxChars,
  focusKey,
}: NodeNotesProps & { host: ExplorationHost }) {
  const drafts = useNoteDrafts(host.orgId);
  const { t, dateLocale } = useI18n();
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const date = dateTimeFormat(dateLocale, { dateStyle: "medium", timeStyle: "short" });
  const mine = drafts.list.filter((draft) => draft.nodeId === node.id);
  const tooLong = [...text].length > maxChars;
  return (
    <section className="exploration-notes" aria-labelledby={`${id}-title`}>
      <h4 className="graph-sheet__heading" id={`${id}-title`}>
        {t("graphCanvas.exploration.notes.title", { count: mine.length })}
      </h4>
      <Notice
        actions={
          host.save === undefined ? undefined : (
            <Button variant="ghost" size="small" onClick={host.save}>
              {t("graphCanvas.exploration.menu.save")}
            </Button>
          )
        }
      >
        {t("graphCanvas.exploration.notes.unsavedDraft")}
      </Notice>
      {mine.length === 0 ? null : (
        <ul className="exploration-notes__list">
          {mine.map((draft) => (
            <li key={draft.id} className="exploration-note">
              <p className="exploration-note__meta">
                <span className="exploration-note__author">
                  {t("graphCanvas.exploration.notes.draft")}
                </span>{" "}
                {date.format(draft.createdAt)}
              </p>
              <p className="exploration-note__text">{draft.text}</p>
              <div className="exploration-note__actions">
                <Button variant="ghost-danger" size="small" onClick={() => drafts.remove(draft.id)}>
                  {t("graphCanvas.exploration.notes.delete")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {host.save === undefined ? null : (
        <form
          className="exploration-notes__form"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() === "" || tooLong) return;
            drafts.add({ nodeId: node.id, caption: node.caption, text: text.trim() });
            setText("");
          }}
        >
          <NoteField
            label={t("graphCanvas.exploration.notes.write")}
            text={text}
            onText={setText}
            maxChars={maxChars}
            error={null}
            focusKey={focusKey}
            field={field}
          />
          <div className="exploration-notes__buttons">
            <Button
              type="submit"
              variant="secondary"
              size="small"
              disabled={text.trim() === "" || tooLong}
            >
              {t("graphCanvas.exploration.notes.keepDraft")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** A saved exploration's notes on the node: everyone reads them, editors write (frame 16). */
function SavedNotes({
  host,
  analysisId,
  exploration,
  node,
  userId,
  maxChars,
  focusKey,
}: NodeNotesProps & { host: ExplorationHost; analysisId: string }) {
  const { t, dateLocale } = useI18n();
  const id = useId();
  const client = useQueryClient();
  const orgId = host.orgId;
  const notes = useQuery({
    queryKey: notesKey(orgId, analysisId),
    queryFn: ({ signal }) => fetchNotes(orgId, analysisId, signal),
  });
  const target = noteNodeOf(exploration, node);
  // Notes deleted a moment ago, still to be brought back (frame 17: 10 seconds).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const mine = (notes.data ?? []).filter(
    (note) => noteMatches(note.node, node) && !hidden.has(note.id),
  );
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<Note | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Note | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const date = dateTimeFormat(dateLocale, { dateStyle: "medium", timeStyle: "short" });
  const tooLong = [...text].length > maxChars;
  const refresh = () => client.invalidateQueries({ queryKey: notesKey(orgId, analysisId) });
  const save = useMutation({
    mutationFn: () =>
      editing === null
        ? createNote(orgId, analysisId, target, text)
        : updateNote(orgId, analysisId, editing.id, text, editing.version),
    onSuccess: () => {
      setText("");
      setEditing(null);
      setError(null);
      setConflict(null);
      void refresh();
    },
    onError: (failure) => {
      if (isApiError(failure, "version_conflict")) {
        setConflict(readNote(failure.current));
        setError(t("graphCanvas.exploration.notes.conflict"));
        return;
      }
      setError(explorationError(t, failure));
    },
  });

  function remove(note: Note) {
    setHidden((current) => new Set([...current, note.id]));
    let undone = false;
    const timer = setTimeout(() => {
      if (undone) return;
      deleteNote(orgId, analysisId, note.id).then(
        () => void refresh(),
        (failure) => {
          setHidden((current) => new Set([...current].filter((n) => n !== note.id)));
          showErrorToast(explorationError(t, failure));
        },
      );
    }, NOTE_UNDO_MS);
    showToast({
      message: t("graphCanvas.exploration.notes.deleted"),
      undo: () => {
        undone = true;
        clearTimeout(timer);
        setHidden((current) => new Set([...current].filter((n) => n !== note.id)));
      },
    });
  }

  return (
    <section className="exploration-notes" aria-labelledby={`${id}-title`}>
      <h4 className="graph-sheet__heading" id={`${id}-title`}>
        {t("graphCanvas.exploration.notes.title", { count: mine.length })}
      </h4>
      {mine.length === 0 ? (
        <p className="graph__note">{t("graphCanvas.exploration.notes.none")}</p>
      ) : (
        <ul className="exploration-notes__list">
          {mine.map((note) => {
            const own = note.authorId !== null && note.authorId === userId;
            return (
              <li key={note.id} className="exploration-note">
                <p className="exploration-note__meta">
                  <span className="exploration-note__author">
                    {own
                      ? t("graphCanvas.exploration.notes.you")
                      : (note.authorName ?? t("graphCanvas.exploration.notes.formerMember"))}
                  </span>{" "}
                  {date.format(note.createdAt)}
                  {note.updatedAt === null
                    ? ""
                    : ` · ${t("graphCanvas.exploration.notes.edited", { at: date.format(note.updatedAt) })}`}
                </p>
                <p className="exploration-note__text">{note.text}</p>
                {host.mayWrite ? (
                  <div className="exploration-note__actions">
                    {own ? (
                      <Button
                        variant="ghost"
                        size="small"
                        onClick={() => {
                          setEditing(note);
                          setText(note.text);
                          setError(null);
                          field.current?.focus();
                        }}
                      >
                        {t("graphCanvas.exploration.notes.edit")}
                      </Button>
                    ) : null}
                    <Button variant="ghost-danger" size="small" onClick={() => remove(note)}>
                      {t("graphCanvas.exploration.notes.delete")}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {host.mayWrite ? (
        <form
          className="exploration-notes__form"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() === "" || tooLong || save.isPending) return;
            save.mutate();
          }}
        >
          <NoteField
            label={
              editing === null
                ? t("graphCanvas.exploration.notes.write")
                : t("graphCanvas.exploration.notes.change")
            }
            text={text}
            onText={setText}
            maxChars={maxChars}
            error={error}
            focusKey={focusKey}
            field={field}
          />
          {conflict === null ? null : (
            <p className="graph__note">
              {t("graphCanvas.exploration.notes.theirs", { text: conflict.text })}
            </p>
          )}
          <div className="exploration-notes__buttons">
            {editing === null ? null : (
              <Button
                variant="ghost"
                size="small"
                onClick={() => {
                  setEditing(null);
                  setText("");
                  setError(null);
                  setConflict(null);
                }}
              >
                {t("graphCanvas.exploration.notes.cancel")}
              </Button>
            )}
            {conflict === null ? null : (
              <Button
                variant="ghost"
                size="small"
                onClick={() => {
                  setEditing(conflict);
                  setConflict(null);
                  setError(null);
                }}
              >
                {t("graphCanvas.exploration.notes.keepMine")}
              </Button>
            )}
            <Button
              type="submit"
              variant="secondary"
              size="small"
              disabled={text.trim() === "" || tooLong || save.isPending}
            >
              {t("graphCanvas.exploration.notes.save")}
            </Button>
          </div>
        </form>
      ) : (
        <p className="graph__note">{t("graphCanvas.exploration.notes.readOnly")}</p>
      )}
    </section>
  );
}

export interface NotesDialogProps {
  orgId: string;
  analysisId: string;
  /** Whether a note's node is in the graph now, and jumping to it. */
  find: (node: NoteNode) => string | null;
  onJump: (nodeId: string) => void;
  onClose: () => void;
}

/** "Notizen" (frame 16): every note, by node; those whose node is missing under "Ohne Knoten". */
export function NotesDialog({ orgId, analysisId, find, onJump, onClose }: NotesDialogProps) {
  const { t, dateLocale } = useI18n();
  const notes = useQuery({
    queryKey: notesKey(orgId, analysisId),
    queryFn: ({ signal }) => fetchNotes(orgId, analysisId, signal),
  });
  const [q, setQ] = useState("");
  const date = dateTimeFormat(dateLocale, { dateStyle: "medium" });
  const shown = (notes.data ?? []).filter(
    (note) =>
      q === "" ||
      note.text.toLowerCase().includes(q.toLowerCase()) ||
      note.node.caption.toLowerCase().includes(q.toLowerCase()),
  );
  const placed = shown.filter((note) => find(note.node) !== null);
  const orphans = shown.filter((note) => find(note.node) === null);
  const item = (note: Note) => {
    const at = find(note.node);
    return (
      <li key={note.id} className="exploration-note">
        <p className="exploration-note__meta">
          {at === null ? (
            <span className="exploration-note__author">{note.node.caption}</span>
          ) : (
            <Button variant="link" onClick={() => onJump(at)}>
              {note.node.caption}
            </Button>
          )}{" "}
          {date.format(note.createdAt)}
        </p>
        <p className="exploration-note__text">{note.text}</p>
      </li>
    );
  };
  return (
    <Dialog
      title={t("graphCanvas.exploration.notes.dialog", { count: notes.data?.length ?? 0 })}
      onClose={onClose}
      size="medium"
    >
      <Field label={t("graphCanvas.exploration.notes.search")}>
        <Input type="search" value={q} onChange={(event) => setQ(event.currentTarget.value)} />
      </Field>
      {notes.isError ? <Notice tone="danger">{errorMessage(t, notes.error)}</Notice> : null}
      {notes.data !== undefined && shown.length === 0 ? (
        <p className="graph__note">{t("graphCanvas.exploration.notes.noneAtAll")}</p>
      ) : null}
      {placed.length === 0 ? null : <ul className="exploration-notes__list">{placed.map(item)}</ul>}
      {orphans.length === 0 ? null : (
        <>
          <h3 className="graph-sheet__heading">{t("graphCanvas.exploration.notes.orphans")}</h3>
          <p className="graph__note">{t("graphCanvas.exploration.notes.orphansLead")}</p>
          <ul className="exploration-notes__list">{orphans.map(item)}</ul>
        </>
      )}
    </Dialog>
  );
}

// ---- the difference to a snapshot ----

/** One difference between a snapshot and the graph now, by the nodes' keys (frame 5). */
export interface Difference {
  added: string[];
  removed: string[];
  changed: { node: string; property: string; before: string; after: string }[];
}

function shown(value: unknown): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The difference from a snapshot (A) to the graph now (B), matched by the exploration's key per
 * label (or the internal id): new nodes, removed ones, and changed property values.
 */
export function differenceOf(
  exploration: Exploration | null,
  before: GraphSet,
  now: readonly Pick<ModelNode, "id" | "labels" | "properties" | "caption">[],
  captionOf: (node: GraphSet["nodes"][number]) => string,
): Difference {
  const keyOf = (node: { id: string; labels: string[]; properties: Record<string, unknown> }) => {
    const label = node.labels[0] ?? "";
    const key = exploration?.keys[label] ?? null;
    const value = key === null ? null : keyValue(node.properties[key]);
    return value === null ? `${label}#${node.id}` : `${label}:${key}=${String(value)}`;
  };
  const was = new Map(before.nodes.map((node) => [keyOf(node), node]));
  const is = new Map(now.map((node) => [keyOf(node), node]));
  const out: Difference = { added: [], removed: [], changed: [] };
  for (const [key, node] of is) {
    const old = was.get(key);
    if (old === undefined) {
      out.added.push(node.caption);
      continue;
    }
    const names = new Set([...Object.keys(old.properties), ...Object.keys(node.properties)]);
    for (const property of [...names].sort()) {
      const a = shown(old.properties[property]);
      const b = shown(node.properties[property]);
      if (a !== b) out.changed.push({ node: node.caption, property, before: a, after: b });
    }
  }
  for (const [key, node] of was) {
    if (!is.has(key)) out.removed.push(captionOf(node));
  }
  return out;
}

/** The key a node is matched by between a snapshot and now: the label's key, else its id. */
function matchKey(
  exploration: Exploration | null,
  node: { id: string; labels: string[]; properties: Record<string, unknown> },
): string {
  const label = node.labels[0] ?? "";
  const key = exploration?.keys[label] ?? null;
  const value = key === null ? null : keyValue(node.properties[key]);
  return value === null ? `${label}#${node.id}` : `${label}:${key}=${String(value)}`;
}

/**
 * The difference from a snapshot (A) to the graph now (B) as the time bar's difference marks it
 * (board Graph084, frames 5 and 6): per drawn node and edge new, changed or the same. What is only
 * in the snapshot is not drawn; it is counted as removed.
 */
export function snapshotOutcome(
  exploration: Exploration | null,
  before: GraphSet,
  model: Pick<GraphModel, "nodes" | "edges">,
): DiffOutcome {
  const was = new Map(before.nodes.map((node) => [matchKey(exploration, node), node]));
  const wasId = new Map(before.nodes.map((node) => [node.id, matchKey(exploration, node)]));
  const nowKeys = model.nodes.map((node) => matchKey(exploration, node));
  const nodes = new Uint8Array(model.nodes.length);
  const counts = {
    added: { nodes: 0, edges: 0 },
    removed: { nodes: 0, edges: 0 },
    changed: { nodes: 0, edges: 0 },
    between: { nodes: 0, edges: 0 },
    outside: { nodes: 0, edges: 0 },
  };
  model.nodes.forEach((node, i) => {
    const old = was.get(nowKeys[i] as string);
    if (old === undefined) {
      nodes[i] = DIFF.added;
      counts.added.nodes += 1;
      return;
    }
    const names = new Set([...Object.keys(old.properties), ...Object.keys(node.properties)]);
    const changed = [...names].some(
      (name) => shown(old.properties[name]) !== shown(node.properties[name]),
    );
    nodes[i] = changed ? DIFF.changed : DIFF.same;
    if (changed) counts.changed.nodes += 1;
  });
  const nowSet = new Set(nowKeys);
  for (const key of was.keys()) if (!nowSet.has(key)) counts.removed.nodes += 1;
  const edgeKey = (from: string | undefined, type: string, to: string | undefined) =>
    `${from ?? ""}\u0000${type}\u0000${to ?? ""}`;
  const wasEdges = new Set(
    before.edges.map((edge) => edgeKey(wasId.get(edge.from), edge.type, wasId.get(edge.to))),
  );
  const nowEdges = new Set<string>();
  const edges = new Uint8Array(model.edges.length);
  model.edges.forEach((edge, i) => {
    const key = edgeKey(nowKeys[edge.source], edge.type, nowKeys[edge.target]);
    nowEdges.add(key);
    if (wasEdges.has(key)) {
      edges[i] = DIFF.same;
    } else {
      edges[i] = DIFF.added;
      counts.added.edges += 1;
    }
  });
  for (const key of wasEdges) if (!nowEdges.has(key)) counts.removed.edges += 1;
  return { nodes, edges, counts };
}

/** The difference to a snapshot as the canvas marks it. */
export interface SnapshotDifference {
  title: string;
  outcome: DiffOutcome;
}

export interface DifferenceDialogProps {
  orgId: string;
  analysisId: string;
  exploration: Exploration | null;
  model: Pick<GraphModel, "nodes" | "edges">;
  /** The panel's caption property, so a removed node is named as the canvas named it. */
  captionProperty: string;
  /** Marks the difference on the canvas and in the table, as the time bar's difference does. */
  onShow: (difference: SnapshotDifference) => void;
  onClose: () => void;
}

/** "Unterschied zu einem Snapshot…" (frames 5, 11): what is new, gone or changed since one. */
export function DifferenceDialog({
  orgId,
  analysisId,
  exploration,
  model,
  captionProperty,
  onShow,
  onClose,
}: DifferenceDialogProps) {
  const nodes = model.nodes;
  const { dateLocale, t, language } = useI18n();
  const id = useId();
  const list = useQuery({
    queryKey: snapshotsKey(orgId, analysisId),
    queryFn: ({ signal }) => fetchSnapshots(orgId, analysisId, signal),
  });
  const [chosen, setChosen] = useState<string>("");
  const snapshot = useQuery({
    queryKey: [...snapshotsKey(orgId, analysisId), chosen],
    queryFn: ({ signal }) => fetchSnapshot(orgId, analysisId, chosen, signal),
    enabled: chosen !== "",
  });
  const date = dateTimeFormat(dateLocale, { dateStyle: "medium", timeStyle: "short" });
  const number = new Intl.NumberFormat(language);
  const difference =
    snapshot.data === undefined || snapshot.data === null
      ? null
      : differenceOf(exploration, snapshot.data.graph, nodes, (node) =>
          nodeCaption(node, captionProperty),
        );
  return (
    <Dialog title={t("graphCanvas.exploration.difference.title")} onClose={onClose} size="large">
      <p className="graph__note">{t("graphCanvas.exploration.difference.lead")}</p>
      {list.isError ? <Notice tone="danger">{errorMessage(t, list.error)}</Notice> : null}
      {list.data !== undefined && list.data.length === 0 ? (
        <Notice>{t("graphCanvas.exploration.difference.none")}</Notice>
      ) : null}
      {list.data === undefined || list.data.length === 0 ? null : (
        <Field label={t("graphCanvas.exploration.difference.pick")} id={`${id}-pick`}>
          <NativeSelect value={chosen} onChange={(event) => setChosen(event.currentTarget.value)}>
            <option value="">{t("graphCanvas.exploration.difference.choose")}</option>
            {list.data.map((s) => (
              <option key={s.id} value={s.id}>
                {`${s.title} · ${date.format(s.createdAt)}`}
              </option>
            ))}
          </NativeSelect>
        </Field>
      )}
      {snapshot.isError ? <Notice tone="danger">{errorMessage(t, snapshot.error)}</Notice> : null}
      {difference === null ? null : (
        <div className="exploration-difference">
          <p>
            {t("graphCanvas.exploration.difference.counts", {
              added: number.format(difference.added.length),
              removed: number.format(difference.removed.length),
              changed: number.format(difference.changed.length),
            })}
          </p>
          {difference.added.length === 0 ? null : (
            <p>
              <span className="exploration-difference__mark" aria-hidden="true">
                +
              </span>{" "}
              {t("graphCanvas.exploration.difference.added")}: {difference.added.join(", ")}
            </p>
          )}
          {difference.removed.length === 0 ? null : (
            <p>
              <span className="exploration-difference__mark" aria-hidden="true">
                −
              </span>{" "}
              {t("graphCanvas.exploration.difference.removed")}: {difference.removed.join(", ")}
            </p>
          )}
          {difference.changed.length === 0 ? null : (
            <table className="exploration-difference__table">
              <caption className="visually-hidden">
                {t("graphCanvas.exploration.difference.changed")}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t("graphCanvas.exploration.difference.node")}</th>
                  <th scope="col">{t("graphCanvas.exploration.difference.property")}</th>
                  <th scope="col">{t("graphCanvas.exploration.difference.before")}</th>
                  <th scope="col">{t("graphCanvas.exploration.difference.after")}</th>
                </tr>
              </thead>
              <tbody>
                {difference.changed.map((row) => (
                  <tr key={`${row.node}\u0000${row.property}`}>
                    <td>{row.node}</td>
                    <td>{row.property}</td>
                    <td>{row.before}</td>
                    <td>{row.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="exploration-difference__buttons">
            <Button
              variant="secondary"
              onClick={() => {
                if (snapshot.data === undefined || snapshot.data === null) return;
                onShow({
                  title: snapshot.data.title,
                  outcome: snapshotOutcome(exploration, snapshot.data.graph, model),
                });
                onClose();
              }}
            >
              {t("graphCanvas.exploration.difference.show")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** While the difference to a snapshot is marked: what it is, its counts, and the way out. */
export function SnapshotDifferenceNotice({
  difference,
  onEnd,
}: {
  difference: SnapshotDifference;
  onEnd: () => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const c = difference.outcome.counts;
  return (
    <div className="exploration-notices" role="status">
      <Notice
        actions={
          <Button variant="ghost" size="small" onClick={onEnd}>
            {t("graphCanvas.exploration.difference.end")}
          </Button>
        }
      >
        {t("graphCanvas.exploration.difference.marked", { title: difference.title })}{" "}
        {t("graphCanvas.exploration.difference.counts", {
          added: number.format(c.added.nodes),
          removed: number.format(c.removed.nodes),
          changed: number.format(c.changed.nodes),
        })}
      </Notice>
    </div>
  );
}
