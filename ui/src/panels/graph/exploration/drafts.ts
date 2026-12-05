import { useCallback, useSyncExternalStore } from "react";
import { isRecord } from "../../../api/client";

/*
 * Notes written before the exploration is saved (board Graph084, frame 17, "Noch nicht
 * gespeichert"): they wait as drafts in this tab (sessionStorage) and are written with
 * "Erkundung speichern". A draft names its node by the id it has in the graph on screen; the key
 * it is found by is the one the exploration is saved with.
 */

export interface NoteDraft {
  id: string;
  /** The node's id in the graph on screen. */
  nodeId: string;
  caption: string;
  text: string;
  createdAt: number;
}

const KEY = "kalzit.exploration.noteDrafts";

const listeners = new Set<() => void>();
let cache: { org: string; text: string | null; list: NoteDraft[] } | null = null;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function keyOf(orgId: string): string {
  return `${KEY}:${orgId}`;
}

function read(orgId: string): NoteDraft[] {
  const text = storage()?.getItem(keyOf(orgId)) ?? null;
  if (cache !== null && cache.org === orgId && cache.text === text) return cache.list;
  let list: NoteDraft[] = [];
  try {
    const parsed: unknown = text === null ? [] : JSON.parse(text);
    list = Array.isArray(parsed)
      ? parsed.flatMap((entry): NoteDraft[] =>
          isRecord(entry) &&
          typeof entry.id === "string" &&
          typeof entry.nodeId === "string" &&
          typeof entry.text === "string"
            ? [
                {
                  id: entry.id,
                  nodeId: entry.nodeId,
                  caption: typeof entry.caption === "string" ? entry.caption : entry.nodeId,
                  text: entry.text,
                  createdAt: typeof entry.createdAt === "number" ? entry.createdAt : 0,
                },
              ]
            : [],
        )
      : [];
  } catch {
    list = [];
  }
  cache = { org: orgId, text, list };
  return list;
}

function write(orgId: string, list: readonly NoteDraft[]) {
  const store = storage();
  if (store === null) return;
  if (list.length === 0) store.removeItem(keyOf(orgId));
  else store.setItem(keyOf(orgId), JSON.stringify(list));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export interface NoteDrafts {
  list: readonly NoteDraft[];
  add: (draft: Omit<NoteDraft, "id" | "createdAt">) => void;
  change: (id: string, text: string) => void;
  remove: (id: string) => void;
  /** Takes the drafts out, to write them to the exploration just saved. */
  take: () => NoteDraft[];
}

/** The drafts of this tab in the organization. */
export function useNoteDrafts(orgId: string): NoteDrafts {
  const list = useSyncExternalStore(
    subscribe,
    () => read(orgId),
    () => read(orgId),
  );
  const add = useCallback(
    (draft: Omit<NoteDraft, "id" | "createdAt">) =>
      write(orgId, [...read(orgId), { ...draft, id: crypto.randomUUID(), createdAt: Date.now() }]),
    [orgId],
  );
  const change = useCallback(
    (id: string, text: string) =>
      write(
        orgId,
        read(orgId).map((draft) => (draft.id === id ? { ...draft, text } : draft)),
      ),
    [orgId],
  );
  const remove = useCallback(
    (id: string) =>
      write(
        orgId,
        read(orgId).filter((draft) => draft.id !== id),
      ),
    [orgId],
  );
  const take = useCallback(() => {
    const taken = read(orgId);
    write(orgId, []);
    return taken;
  }, [orgId]);
  return { list, add, change, remove, take };
}
