import { orgPath, send } from "../datasources/api";

/*
 * Kept apart from ./api, which the first page load carries (the command palette and the
 * dashboards read it): only the pages that save explorations need this.
 */

/**
 * "Speichern als…" with the notes (board Graph084, frame 17): the notes of exploration `from`
 * are copied onto exploration `id`, with their authors and times (docs/api/explorations.md).
 */
export async function copyNotes(orgId: string, id: string, from: string): Promise<void> {
  await send("POST", orgPath(orgId, "analyses", id, "notes", "copy"), { from });
}
