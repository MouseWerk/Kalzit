import { isRecord } from "../../../api/client";
import type { GraphSet, QueryOutcome, TimeRange } from "../../../api/generated/shapes";
import { orgPath, send } from "../../../features/datasources/api";
import { type KeyValue, keyValue } from "./model";

/**
 * The routes of explorations beyond the analyses' own (docs/api/explorations.md): a stored step
 * run for the person who opens it, notes on nodes, and snapshots.
 */
function path(orgId: string, analysisId: string, ...rest: string[]): string {
  return orgPath(orgId, "analyses", analysisId, ...rest);
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export type StepFound = "found" | "missing" | "ambiguous";

export interface StepAnswer {
  /** null when the source could not be asked; `outcome` holds the error then. */
  node: StepFound | null;
  outcome: QueryOutcome | null;
  total: number | null;
}

export async function runStoredStep(
  orgId: string,
  analysisId: string,
  index: number,
  timeRange: TimeRange,
  signal?: AbortSignal,
): Promise<StepAnswer> {
  const body = await send(
    "POST",
    path(orgId, analysisId, "exploration", "steps", String(index)),
    { timeRange },
    signal,
  );
  const answer = isRecord(body) ? body : {};
  const node =
    answer.node === "found" || answer.node === "missing" || answer.node === "ambiguous"
      ? answer.node
      : null;
  return {
    node,
    outcome: isRecord(answer.outcome) ? (answer.outcome as unknown as QueryOutcome) : null,
    total: typeof answer.total === "number" ? answer.total : null,
  };
}

/** The node a note is written on, by its label's key (or the internal id). */
export interface NoteNode {
  label: string;
  key?: string;
  value: KeyValue;
  caption: string;
}

export interface Note {
  id: string;
  node: NoteNode;
  text: string;
  authorId: string | null;
  authorName: string | null;
  createdAt: number;
  updatedAt: number | null;
  version: number;
}

function readNoteNode(value: unknown): NoteNode | null {
  if (!isRecord(value) || typeof value.label !== "string") return null;
  const v = keyValue(value.value);
  if (v === null) return null;
  const out: NoteNode = {
    label: value.label,
    value: v,
    caption: typeof value.caption === "string" ? value.caption : "",
  };
  if (typeof value.key === "string") out.key = value.key;
  return out;
}

export function readNote(value: unknown): Note | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.text !== "string") {
    return null;
  }
  const node = readNoteNode(value.node);
  if (node === null) return null;
  return {
    id: value.id,
    node,
    text: value.text,
    authorId: textOrNull(value.authorId),
    authorName: textOrNull(value.authorName),
    createdAt: num(value.createdAt),
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : null,
    version: num(value.version),
  };
}

function readItems<T>(body: unknown, read: (value: unknown) => T | null): T[] {
  if (!isRecord(body) || !Array.isArray(body.items)) return [];
  return body.items.flatMap((item) => {
    const out = read(item);
    return out === null ? [] : [out];
  });
}

export const notesKey = (orgId: string, analysisId: string) =>
  ["explorations", orgId, analysisId, "notes"] as const;

export async function fetchNotes(
  orgId: string,
  analysisId: string,
  signal?: AbortSignal,
): Promise<Note[]> {
  return readItems(
    await send("GET", path(orgId, analysisId, "notes"), undefined, signal),
    readNote,
  );
}

export async function createNote(
  orgId: string,
  analysisId: string,
  node: NoteNode,
  text: string,
): Promise<Note> {
  const note = readNote(await send("POST", path(orgId, analysisId, "notes"), { node, text }));
  if (note === null) throw new Error("unreadable note");
  return note;
}

export async function updateNote(
  orgId: string,
  analysisId: string,
  noteId: string,
  text: string,
  version: number,
): Promise<Note> {
  const note = readNote(
    await send("PUT", path(orgId, analysisId, "notes", noteId), { text, version }),
  );
  if (note === null) throw new Error("unreadable note");
  return note;
}

export async function deleteNote(orgId: string, analysisId: string, noteId: string) {
  await send("DELETE", path(orgId, analysisId, "notes", noteId));
}

export interface SnapshotSummary {
  id: string;
  title: string;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  expiresAt: number;
  sizeBytes: number;
  notes: boolean;
  /** Anyone with its link sees it. */
  public: boolean;
  mayDelete: boolean;
}

export interface Snapshot extends SnapshotSummary {
  graph: GraphSet;
  notesList: Note[] | null;
}

function readSummary(value: unknown): SnapshotSummary | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    title: typeof value.title === "string" ? value.title : "",
    createdBy: textOrNull(value.createdBy),
    createdByName: textOrNull(value.createdByName),
    createdAt: num(value.createdAt),
    expiresAt: num(value.expiresAt),
    sizeBytes: num(value.sizeBytes),
    notes: value.notes === true,
    public: value.public === true,
    mayDelete: value.mayDelete === true,
  };
}

export const snapshotsKey = (orgId: string, analysisId: string) =>
  ["explorations", orgId, analysisId, "snapshots"] as const;

export async function fetchSnapshots(
  orgId: string,
  analysisId: string,
  signal?: AbortSignal,
): Promise<SnapshotSummary[]> {
  return readItems(
    await send("GET", path(orgId, analysisId, "snapshots"), undefined, signal),
    readSummary,
  );
}

export async function fetchSnapshot(
  orgId: string,
  analysisId: string,
  snapshotId: string,
  signal?: AbortSignal,
): Promise<Snapshot | null> {
  const body = await send(
    "GET",
    path(orgId, analysisId, "snapshots", snapshotId),
    undefined,
    signal,
  );
  const summary = readSummary(body);
  if (summary === null || !isRecord(body) || !isRecord(body.graph)) return null;
  const graph = body.graph as unknown as GraphSet;
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return null;
  return {
    ...summary,
    graph,
    notesList: Array.isArray(body.notesList)
      ? body.notesList.flatMap((n) => {
          const note = readNote(n);
          return note === null ? [] : [note];
        })
      : null,
  };
}

export async function createSnapshot(
  orgId: string,
  analysisId: string,
  body: {
    title: string;
    timeRange: TimeRange;
    notes: boolean;
    expiresAt?: number | undefined;
    view?: Record<string, unknown> | undefined;
    /** Anyone with the link sees it; the answer then holds its token, shown this once. */
    public?: boolean | undefined;
  },
): Promise<{ summary: SnapshotSummary; token: string | null }> {
  const answer = await send("POST", path(orgId, analysisId, "snapshots"), body);
  const summary = readSummary(answer);
  if (summary === null) throw new Error("unreadable snapshot");
  const token = isRecord(answer) && typeof answer.token === "string" ? answer.token : null;
  return { summary, token };
}

export async function deleteSnapshot(orgId: string, analysisId: string, snapshotId: string) {
  await send("DELETE", path(orgId, analysisId, "snapshots", snapshotId));
}
