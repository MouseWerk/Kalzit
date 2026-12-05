import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { GraphSet, TimeRange } from "../../../api/generated/shapes";
import { Button } from "../../../components/Button";
import { Dialog } from "../../../components/Dialog";
import { Field, Input, NativeSelect } from "../../../components/Field";
import { Notice } from "../../../components/Notice";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../../components/ToolbarMenu";
import { errorMessage } from "../../../features/dashboards/ui/errors";
import { errorReason } from "../../../features/datasources/reasons";
import { type MessageKey, type Translate, useI18n } from "../../../i18n/i18n";
import { withBase } from "../../../lib/basePath";
import { showErrorToast, showToast } from "../../../lib/toasts";
import type { ExplorationHost } from "../../host";
import { nodeCaption } from "../adapter";
import type { ModelNode } from "../model";
import {
  createSnapshot,
  fetchNotes,
  fetchSnapshot,
  fetchSnapshots,
  type Note,
  type NoteNode,
  notesKey,
  snapshotsKey,
} from "./api";
import { type Exploration, keyValue, type NodeRef } from "./model";
import type { ReplayState } from "./useExploration";
import "../graph.css";
import "../../../features/dashboards/ui/shared.css";
import "./exploration.css";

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

const REASONS: Record<string, MessageKey> = {
  "exploration.notes_limit": "graphCanvas.exploration.reason.notesLimit",
  "exploration.note_too_long": "graphCanvas.exploration.reason.noteTooLong",
  "exploration.note_empty": "graphCanvas.exploration.reason.noteEmpty",
  "exploration.note_author": "graphCanvas.exploration.reason.noteAuthor",
  "exploration.snapshots_limit": "graphCanvas.exploration.reason.snapshotsLimit",
  "exploration.snapshot_too_large": "graphCanvas.exploration.reason.snapshotTooLarge",
  "exploration.snapshot_failed": "graphCanvas.exploration.reason.snapshotFailed",
};

/** The text of an exploration's refusal; other errors as everywhere. */
export function explorationError(t: Translate, error: unknown): string {
  const reason = errorReason(error);
  const key = reason === undefined ? undefined : REASONS[reason.reason];
  if (key !== undefined) {
    const params = reason?.params ?? {};
    return t(key, { max: params.max ?? "", size: params.size ?? "" });
  }
  return errorMessage(t, error);
}

// ---- the menu ----

export interface ExplorationMenuProps {
  host: ExplorationHost;
  onNotes: () => void;
  onSnapshot: () => void;
  onDifference: () => void;
}

/** "Erkundung" in the panel's toolbar (frame 11): save, save as, link, notes, snapshot, difference. */
export function ExplorationMenu({ host, onNotes, onSnapshot, onDifference }: ExplorationMenuProps) {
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
      key: "link",
      label: t("graphCanvas.exploration.menu.link"),
      icon: "link",
      onSelect: () => {
        const url = `${window.location.origin}${withBase(`/explore?analysis=${encodeURIComponent(saved)}`)}`;
        void navigator.clipboard?.writeText(url).then(
          () => showToast({ message: t("graphCanvas.exploration.menu.linkCopied") }),
          () => showErrorToast(t("graphCanvas.exploration.menu.linkFailed")),
        );
      },
    });
    entries.push({
      key: "notes",
      label: t("graphCanvas.exploration.menu.notes", { count: notes }),
      onSelect: onNotes,
    });
    entries.push({
      key: "snapshot",
      label: t("graphCanvas.exploration.menu.snapshot"),
      onSelect: onSnapshot,
      disabled: !host.mayShare,
      note: host.mayShare ? undefined : t("graphCanvas.exploration.menu.needsShare"),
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
}

/** While the stored steps run, the steps that failed, and the nodes not found again (frames 12, 13). */
export function ExplorationNotices({
  exploration,
  replay,
  onCancel,
  onRetry,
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
        <Notice>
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
  const { t, language } = useI18n();
  const notes = useQuery({
    queryKey: notesKey(orgId, analysisId),
    queryFn: ({ signal }) => fetchNotes(orgId, analysisId, signal),
  });
  const [q, setQ] = useState("");
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium" });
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

// ---- snapshots ----

export interface SnapshotDialogProps {
  orgId: string;
  analysisId: string;
  title: string;
  timeRange: TimeRange;
  /** The view to keep with it, by the ids of the graph in view. */
  view: () => Record<string, unknown>;
  onClose: () => void;
}

/** "Snapshot erstellen" (frame 14): the graph as it is now, kept in Kalzit, for 30 days by default. */
export function SnapshotDialog({
  orgId,
  analysisId,
  title,
  timeRange,
  view,
  onClose,
}: SnapshotDialogProps) {
  const { t, language } = useI18n();
  const client = useQueryClient();
  const formId = useId();
  const [name, setName] = useState(() =>
    t("graphCanvas.exploration.snapshot.defaultName", {
      title,
      date: new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(Date.now()),
    }),
  );
  const [withNotes, setWithNotes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = useMutation({
    mutationFn: () =>
      createSnapshot(orgId, analysisId, {
        title: name.trim(),
        timeRange,
        notes: withNotes,
        view: view(),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: snapshotsKey(orgId, analysisId) });
      showToast({ message: t("graphCanvas.exploration.snapshot.made") });
      onClose();
    },
    onError: (failure) => setError(explorationError(t, failure)),
  });
  return (
    <Dialog
      title={t("graphCanvas.exploration.snapshot.title")}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() !== "" && !make.isPending) make.mutate();
      }}
      footer={
        <Button type="submit" variant="primary" disabled={name.trim() === "" || make.isPending}>
          {t("graphCanvas.exploration.snapshot.make")}
        </Button>
      }
    >
      <p className="graph__note">{t("graphCanvas.exploration.snapshot.lead")}</p>
      {error === null ? null : <Notice tone="danger">{error}</Notice>}
      <Field label={t("graphCanvas.exploration.snapshot.name")} id={`${formId}-name`}>
        <Input
          value={name}
          maxLength={200}
          onChange={(event) => setName(event.currentTarget.value)}
          data-autofocus
        />
      </Field>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={withNotes}
          onChange={(event) => setWithNotes(event.currentTarget.checked)}
        />
        {t("graphCanvas.exploration.snapshot.notes")}
      </label>
      <p className="graph__note">{t("graphCanvas.exploration.snapshot.expiry")}</p>
    </Dialog>
  );
}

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

export interface DifferenceDialogProps {
  orgId: string;
  analysisId: string;
  exploration: Exploration | null;
  nodes: readonly ModelNode[];
  /** The panel's caption property, so a removed node is named as the canvas named it. */
  captionProperty: string;
  onClose: () => void;
}

/** "Unterschied zu einem Snapshot…" (frames 5, 11): what is new, gone or changed since one. */
export function DifferenceDialog({
  orgId,
  analysisId,
  exploration,
  nodes,
  captionProperty,
  onClose,
}: DifferenceDialogProps) {
  const { t, language } = useI18n();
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
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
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
        </div>
      )}
    </Dialog>
  );
}
