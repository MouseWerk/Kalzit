# Explorations API

An exploration ("Erkundung", board `Graph084.dc.html`, frames 11 to 17) is the state of the graph
explorer kept under a name: the query, the explorer's steps, the key each label's nodes are found
again by, and the view (positions, pins, selection, what was hidden, the camera). The filters and
the time bar are part of the visualization's options, as for any saved analysis.

An exploration is a saved analysis of its own kind (docs/api/analyses.md): it lives in the same
folders, is listed, saved, versioned, trashed, restored, purged and owned with the same routes and
the same rights. No right is new. All routes are under `/api/orgs/{orgId}`.

Nothing here writes to the data source. Explorations, notes and snapshots live in Kalzit's own
database, and everything works without a connection outside Kalzit and the data source.

## Model

The analysis model (docs/api/analyses.md, "Model") with `exploration`:

```ts
interface Exploration {
  datasourceId: string;                    // the source the steps ask: one of the model's targets' sources
  keys: Record<string, string | null>;     // per label, the property its nodes are found by; null: the internal id
  nodes: NodeRef[];                        // every node the steps and the view name
  steps: Step[];                           // the explorer's steps, in order
  view: {
    positions?: { id: string; x: number; y: number }[];
    pinned?: string[];
    selected?: string[];
    hidden?: string[];
    hiddenEdges?: { from: string; to: string; type: string }[];
    camera?: { x: number; y: number; ratio: number };
  };
}
interface NodeRef {
  id: string;          // the node's id when the exploration was saved
  label: string;       // has an entry in `keys`
  value?: string | number | boolean;  // the key's value; left out when the key is the internal id
  caption?: string;    // for the warning when the node is missing
}
interface Step {
  node: string;        // an id of `nodes`
  limit: number;       // 1 to 200 neighbours
  skip?: number;       // neighbours skipped ("load more"), at most 100,000
  types?: string[];    // edge types to follow; empty: all
  direction?: "both" | "out" | "in";
}
```

- Ids in `steps`, `view` and `hiddenEdges` must be ids of `nodes`, each node once in each list; a
  node's `value` is given exactly when its label has a key, and an `int64` the source sent as
  `{"$type": "int64", "value": "..."}` may be given as that object. Coordinates lie within 1e9 of
  zero; at most 20,000 nodes and 1,000 labels; names of at most 512 characters.
- The visualization is a graph panel (`network`); a search template cannot be an exploration.
- Errors are `422 validation` on `model`, with the place in the message
  (`model.exploration.view.selected names a node that is not in nodes`).
- **Keys.** The UI suggests a property that is set and unique for every loaded node of the label;
  without one, the label's nodes are found by the internal id, which a reload of the database can
  change (the UI warns). When the exploration opens, a key value that matches no node leaves the
  node missing; one that matches several is not taken (`ambiguous`).

### Limits

Admin settings (docs/api/settings-dashboards.md); an organization may only lower them.
`GET /orgs/{orgId}/graph/limits` answers the values in effect as `maxExplorations`,
`maxExplorationSteps`, `maxExplorationBytes`, `maxNotes` and `maxNoteChars`.

| Limit | Default | Refusal |
|---|---|---|
| explorations per organization, outside the trash | 2,000 | `409 conflict`, reason `exploration.limit` (`max`), on create, on a save that makes an analysis an exploration, and on a restore from the trash |
| steps per exploration | 50 | `422 validation`, reason `exploration.too_many_steps` (`max`), when the steps are new or changed |
| size of the stored model | 2 MB | `422 validation`, reason `exploration.too_large` (`max`) |
| notes per exploration | 500 | `409 conflict`, reason `exploration.notes_limit` (`max`) |
| characters per note | 2,000 | `422 validation`, reason `exploration.note_too_long` (`max`) |

### Rights

| Action | Needs |
|---|---|
| open, run the stored query and steps, read notes and snapshots | `analyses:read` on the exploration |
| save, rename, delete | `analyses:write` (in the folder) as for analyses; new or changed queries need `datasources:query` on their sources, and new or changed steps `datasources:query` on the exploration's source |
| write a note, delete a note | `analyses:write` on the exploration |
| copy the notes of another exploration | `analyses:write` on the exploration and `analyses:read` on the other |
| change a note | its author, holding `analyses:write` |
| make a snapshot | `analyses:read` and `dashboards:share` on the exploration |
| delete a snapshot | its maker, or `dashboards:share` on the exploration |

What the caller may not see answers `404 not_found`, also for a plain analysis on the exploration
routes; what they see but may not do, `403 forbidden`.

## Answers

The analysis answer (docs/api/analyses.md, "The analysis") carries `kind` (`analysis`,
`template` or `exploration`) and, for an exploration, `exploration: { nodes, steps, notes }`: how
many nodes it names, steps it holds and notes are written on it. `GET /analyses` and
`GET /analyses/counts` take `explorations=true` (only explorations) or `explorations=false` (none).

## Routes

| Route | Answer |
|---|---|
| `POST /analyses/{analysisId}/exploration/steps/{index}` | runs stored step `index` (from 0): body `{ "timeRange": {from, to}, "refresh"?: boolean }`. Answers `{ "node", "outcome", "total" }`: `node` is `found`, `missing` (no node has the key value) or `ambiguous` (several have it; nothing is loaded), or `null` when the source could not be asked; `outcome` the neighbours as a `graph` answer or the error (a source's error text only for callers who may read or query the source, as for panels); `total` how many neighbours the step reaches in all, when the source said. `422`, reason `exploration.kind`, for a source the explorer cannot ask (Neo4j and Memgraph only). A trashed exploration, an unknown index and a plain analysis are `404` |
| `GET /analyses/{analysisId}/notes` | `{ "items": Note[] }`, oldest first; also for an exploration in the trash |
| `POST /analyses/{analysisId}/notes` | `{ "node": NoteNode, "text" }`: `201` the note |
| `POST /analyses/{analysisId}/notes/copy` | `{ "from" }`: copies the notes of exploration `from` onto this one ("Speichern als…" with the notes), with their authors and times, as new notes of this one. Needs `analyses:write` here and `analyses:read` on `from`; `200 { "items": Note[] }`, every note of this one. `from` is another exploration (`422`); the copy stays within `graph.max_notes` (`409`, reason `exploration.notes_limit`); when a note of `from` is longer than `graph.max_note_chars` allows now (the limit was lowered since), nothing is copied (`422`, reason `exploration.note_too_long`, `max`), so no note is cut or left behind |
| `PUT /analyses/{analysisId}/notes/{noteId}` | `{ "text", "version" }`: `200` the note with the next version; `403`, reason `exploration.note_author`, for anyone but its author; `409 version_conflict` with the stored note as `current` when it changed meanwhile |
| `DELETE /analyses/{analysisId}/notes/{noteId}` | `204` |
| `GET /analyses/{analysisId}/snapshots` | `{ "items": SnapshotSummary[] }`, newest first, without expired or revoked ones |
| `POST /analyses/{analysisId}/snapshots` | `{ "title", "timeRange", "expiresAt"?, "view"?, "notes"?, "public"? }`: runs the stored query and every stored step with the caller's reading rights and keeps the graph they loaded together, in the `graph` shape, with `view` (by the ids of the graph in view) and, with `notes: true`, the notes as they are now. `201` the summary. `expiresAt` defaults to 30 days and is at most `sharing.max_expiry_days` away (`sharing.expiry_invalid`); the size is at most `sharing.snapshot_max_bytes` (`422`, reason `exploration.snapshot_too_large`, `max`, `size`); nothing loaded is `422`, reason `exploration.snapshot_failed`; more than 50 snapshots of one exploration is `409`, reason `exploration.snapshots_limit`; snapshots of explorations count against the organization's `sharing.snapshots_per_org` and `sharing.snapshot_bytes_per_org` together with the dashboards' (`409`, reasons `sharing.too_many_snapshots` and `sharing.snapshot_storage_full`). A step that fails or finds no node leaves its part out. With `public: true` see "Public links and public snapshots"; the answer then carries the `token`, shown this once |
| `GET /analyses/{analysisId}/snapshots/{snapshotId}` | the summary with `graph`, `view` and `notesList` (`null` without notes) |
| `DELETE /analyses/{analysisId}/snapshots/{snapshotId}` | `204`. An internal snapshot is removed by its creator or anyone who may share the exploration; a public one only by its creator or an organization admin (`403`, reason `exploration.snapshot_not_yours`), audited as `exploration.snapshot_revoked` |

```ts
interface NoteNode {
  label: string;
  key?: string;                       // the label's key property; left out: the internal id
  value: string | number | boolean;   // the key's value, or the internal id
  caption: string;                    // the node's caption when the note was written
}
interface Note {
  id: string;
  node: NoteNode;
  text: string;                       // plain text; line breaks allowed, other control characters not
  authorId: string | null;
  authorName: string | null;          // null once the account is gone
  createdAt: number;
  updatedAt: number | null;           // set by the first change ("bearbeitet")
  version: number;
}
interface SnapshotSummary {
  id: string; title: string;
  createdBy: string | null; createdByName: string | null;
  createdAt: number; expiresAt: number; sizeBytes: number;
  notes: boolean;                     // the notes were given along
  public: boolean;                    // anyone with its link sees it
  mayDelete: boolean;
}
```

- A note names its node by the key (`NoteNode`), so it finds the node again when the exploration
  opens; a note whose node is missing is listed "Ohne Knoten". Notes are no part of the versions:
  restoring an older version leaves them. They go into the trash with the exploration and are
  deleted with it when it is purged. A blank note is `422`, reason `exploration.note_empty`.
- A snapshot never changes. Expired snapshots are no longer listed or read, and are deleted 30 days
  after they expired. The time bar compares the graph in view with one ("Unterschied zu einem
  Snapshot").

## Public links and public snapshots

Board Graph084, frames 14 and 15. The rules of the dashboards' public links and snapshots
(docs/api/sharing.md) on an exploration:

- Making one needs a signed-in person (API tokens are refused), `dashboards:public`, read on the
  exploration, query rights on its sources and public sharing on for the server and the
  organization (`sharing.public_off`, `sharing.sources_forbidden`). An expiry is required: 30 days
  by default, at most `sharing.max_expiry_days`.
- A **public link** runs the exploration's stored query and steps with the rights its creator
  holds at that moment, over the exploration's stored range (else the last 6 hours), on every
  visit, like a dashboard's public live link: no answer is kept between visits. Every request checks the token, expiry, revocation, the
  switches and the creator's rights before anything runs.
- A **public snapshot** (`POST /analyses/{analysisId}/snapshots` with `public: true`) is the
  graph as it is now, stored as visitors get it. It needs the same as a link and is served only
  while the creator keeps those rights on the sources it came from.
- Visitors get only what the drawing shows (rule D2): the panel's steps run on the server and
  properties the drawing does not show are left out; the view (positions, pins, hidden nodes and
  edges, camera) by the ids of that answer, without a selection; with `notes` the notes on its
  nodes, without their authors. No source name, query text or error text. Every unavailable case
  (unknown, expired, revoked, suspended, nothing loaded) is the same `404`, which the page shows
  as "Dieser Link ist nicht verfügbar."
- A link or snapshot is suspended while public sharing is off, the creator is gone or lost a
  right, or the exploration is in the trash (`suspendedReason` `explorationTrashed`); it resumes
  when that changes, until it expires. Revoking is final; a revoked snapshot's content is deleted
  at once. Revoked and expired ones are deleted 30 days later.
- Saving an exploration with active public links needs `dashboards:public` (`403`, reason
  `exploration.public_links_active`, `links`, on the field `model` or `version`). So does writing
  a note (new, changed or copied) while an active link shows notes (on the field `text` or
  `from`); links without notes are not reached.
- A link whose last run left a part out (a step failed, a node was not found again) carries
  `failedAt` for its creator; visitors only learn that the graph is not complete.

| Route | Answer |
|---|---|
| `POST /analyses/{analysisId}/public-links` | `{ "expiresAt"?, "notes"? }`: `201 { "link": ExplorationLink, "token" }`; the token is shown this once |
| `GET /exploration-links` | `Page<ExplorationLink>`, newest first; `mine=true` only the caller's own (organization admins see everyone's without it, others only their own); `analysisId` one exploration's |
| `PATCH /exploration-links/{linkId}` | `{ "expiresAt" }`: the link; the creator or an organization admin; not for an ended link |
| `POST /exploration-links/{linkId}/revoke` | `204`; final |
| `GET /exploration-snapshots` | `Page<ExplorationSnapshotShare>`: internal and public snapshots of explorations, as the links |
| `PATCH /exploration-snapshots/{snapshotId}` | `{ "expiresAt" }`: the snapshot |
| `POST /exploration-snapshots/{snapshotId}/revoke` | `204`; final, its content is deleted |
| `GET /public/explorations/{token}` | without an account: `PublicExploration` with `expiresAt` and `now` |
| `GET /public/exploration-snapshots/{token}` | without an account: `PublicExploration` with `expiresAt` and `now` |

```ts
interface ExplorationLink {
  id: string; analysisId: string;
  analysisTitle?: string;             // left out when the caller may not read the exploration
  createdBy: string | null; createdByName: string | null;
  createdAt: number; expiresAt: number;
  notes: boolean;                     // the notes go along, without their authors
  views: number; lastViewedAt: number | null;
  revokedAt: number | null;
  failedAt: number | null;            // the last run left a part out
  status: "active" | "suspended" | "expired" | "revoked";
  suspendedReason?: "sharingOff" | "creatorRemoved" | "creatorRights" | "explorationTrashed";
}
interface ExplorationSnapshotShare {
  id: string; analysisId: string; analysisTitle?: string; title: string;
  public: boolean;
  createdBy: string | null; createdByName: string | null;
  createdAt: number; expiresAt: number; sizeBytes: number;
  views: number; lastViewedAt: number | null; revokedAt: number | null;
  status: "active" | "suspended" | "expired" | "revoked";
  suspendedReason?: "sharingOff" | "creatorRemoved" | "creatorRights" | "explorationTrashed";
}
interface PublicExploration {
  title: string;
  panel: PublicPanel;                 // as on a public dashboard (docs/api/sharing.md)
  response: QueryResponse;            // the graph as the panel draws it
  view: View;                         // by the ids of `response`, no selection
  notes?: { nodeId: string; text: string; createdAt: number; updatedAt: number | null }[];
  complete: boolean;                  // false: a part could not be loaded
  found: number; named: number;       // nodes of the exploration found again, of all it names
  loadedAt: number;                   // when the answer was loaded or the snapshot made
}
```

## Reasons

As in docs/api/datasources.md, "Reasons": `reason` and `params` next to `code`, translated by the
UI, with `message` as the English fallback.

| Reason | Params | When |
|---|---|---|
| `exploration.limit` | `max` | `409 conflict`: the organization keeps `graph.max_explorations` explorations outside the trash |
| `exploration.too_many_steps` | `max` | `422 validation`: more new or changed steps than `graph.max_exploration_steps` |
| `exploration.too_large` | `max` | `422 validation`: the stored model would be larger than `graph.max_exploration_bytes` |
| `exploration.kind` | | `422 validation`: the explorer cannot ask the exploration's source (Neo4j and Memgraph only) |
| `exploration.notes_limit` | `max` | `409 conflict`: the exploration holds `graph.max_notes` notes |
| `exploration.note_empty` | | `422 validation`: a blank note |
| `exploration.note_too_long` | `max` | `422 validation`: a note longer than `graph.max_note_chars` characters |
| `exploration.note_author` | | `403 forbidden`: only its author changes a note |
| `exploration.snapshots_limit` | `max` | `409 conflict`: the exploration keeps 50 snapshots |
| `exploration.snapshot_too_large` | `max`, `size` | `422 validation`: the snapshot would be larger than `sharing.snapshot_max_bytes` |
| `exploration.snapshot_failed` | | `422 validation`: neither the query nor a step loaded anything to keep |
| `exploration.public_links_active` | `links` | `403 forbidden`: saving an exploration with active public links, or writing a note while one shows notes, needs `dashboards:public` |
| `exploration.snapshot_not_yours` | | `403 forbidden`: a public snapshot is removed only by its creator or an organization admin |

## Audit

Explorations use the analyses' events (`analysis.created`, `analysis.updated`,
`analysis.deleted`, ...) with `"kind": "exploration"` in the summary. Besides:
`exploration.note_created` and `exploration.note_deleted` (`{noteId}`, never the text),
`exploration.note_updated` (`{noteId, version}`, never the text),
`exploration.notes_copied` (`{from, count}`),
`exploration.snapshot_created` (`{snapshotId, notes, public, expiresAt}`),
`exploration.snapshot_deleted` (`{snapshotId}`),
`exploration.snapshot_expiry_changed` (`{snapshotId, from, to}`),
`exploration.snapshot_revoked` (`{snapshotId, public, views}`; removing a public snapshot: `{snapshotId, public}`),
`exploration.public_link_created` (`{linkId, expiresAt, notes}`),
`exploration.public_link_expiry_changed` (`{linkId, from, to}`) and
`exploration.public_link_revoked` (`{linkId, createdBy, views}`); never a token. Events are about the analysis (`resourceType`
`analysis`) and follow its visibility in the audit log. Reading and running leave no entry.
