English | [Deutsch](de/graph-explorations.md)

# Graph explorations

When you explore a graph step by step, loading the neighbours of one node and then of the next,
the way you took is worth keeping. An **exploration** keeps it under a name: the query, the
explorer's steps and how the drawing looked. You or a colleague can open it later, write notes on
its nodes, freeze it as a snapshot and share it. API: [explorations](../api/explorations.md).

Nothing in an exploration writes to the data source. Explorations, notes and snapshots live in
Kalzit's own database.

## Which sources

Explorations work with **Neo4j** and **Memgraph** sources. The **Exploration** menu sits on the
graph in Explore and on the page of a saved exploration. Other graph sources can show and explore
a graph, but cannot keep it as an exploration.

## Saving an exploration

Run a Cypher query in [Explore](explore.md), click nodes to load their neighbours, arrange the
drawing as you like, then choose **Exploration** > **Save exploration**. The dialog shows what is
kept:

- the query and the **explorer steps**, in order (which node, which edge types, how many
  neighbours);
- the view: positions, pinned nodes, the selection, hidden nodes and edges, and the zoom and
  section; filters and the time bar belong to the view and are saved with it;
- per label, the property the nodes are **Found again by**.

The way is saved, not the result. When the exploration opens, the query and the steps run again,
with the rights of whoever opens it, so it shows today's data. The undo history of the view is not
saved.

**Found again by** matters because the database may have changed in between. Kalzit suggests a
property that is set and unique for every loaded node of a label (**Unique in the result**).
Without one, the nodes are found by the database's internal id, marked **not stable**: such ids can
change when the database is loaded again, and then Kalzit cannot find those nodes again. Choose a
unique property where you can.

**Save as…** keeps a copy under a new name and asks whether the notes come along.

## Opening it again

Open an exploration from the **Saved** list or from a link. The steps run one after the other; you
can look at what is there already, and positions and the selection follow at the end. When a step
fails, the graph is incomplete and **Retry the step** tries it again.

A node that is no longer found (its key value matches no node, or matches several, in which case
Kalzit takes none) is named in a notice and drawn as a dashed placeholder where it stood. The
exploration stays as it was saved until you save it again; **Remove placeholders** clears them
from the drawing.

## Folders and rights

An exploration is a saved analysis of its own kind ([Saved analyses](saved-analyses.md)): it lives
in the same folders, has versions, goes to the trash and has an owner team like any analysis. No
new permission is needed.

| What | Needs |
|---|---|
| Open it, run its steps, read notes and snapshots | `analyses:read` on the exploration |
| Save, rename, delete | `analyses:write` in the folder; new or changed queries and steps also need `datasources:query` on the source |
| Write or delete a note | `analyses:write` on the exploration; only the author changes a note |
| Make a snapshot | `analyses:read` and `dashboards:share` |
| Make a public link or public snapshot | `dashboards:public` and query rights on the source |

Viewers can therefore open and read explorations shared with them, but not change them.

## Notes

Notes sit on nodes. A note finds its node by the same key as the exploration, so it comes back
when the exploration opens again. Nodes with notes carry a small mark with their count.

- Write one with Shift+N on a selected node, or **Note…** in a node's menu. A note is plain text
  of at most 2,000 characters.
- The node's sheet shows its notes; the table view has a column **Note**.
- **Exploration** > **Notes (N)…** lists every note with author and time, with a search. Notes
  whose node is missing right now stand under **Without a node** and return when the node does.
- Only the author changes a note; anyone who may edit the exploration may delete one. When two
  people change the same note, the second sees the saved version and decides.
- Before the exploration is saved for the first time, notes wait in the tab as drafts
  (**Keep as draft**) and are written with **Save exploration**.

Notes are not part of the versions: restoring an older version leaves them as they are.

## Snapshots and the difference

**Exploration** > **Make a snapshot…** freezes the graph as it is now. No query runs any more,
and the snapshot never changes. It can keep the notes as they are at that moment. A snapshot
expires (30 days unless you choose another date) and is deleted 30 days after it expired.

**Difference to a snapshot…** compares a snapshot of this exploration (A) with the graph now (B),
by the nodes' keys: what is new, what was removed and which properties changed, with the value in
the snapshot and now. **Show on the graph** marks them on the drawing and in the table, as the time
bar's difference does; **End the difference** goes back. The time bar can pick a snapshot for its
comparison too ([Time in the graph](graph-time.md)).

## Sharing

**Exploration** > **Share…** opens the same share dialog as a dashboard:

- **Link in the organization** copies a link; it needs sign-in and read rights on the exploration.
- **Public link** for people without an account. It runs the saved query and steps on every visit
  with your current rights and shows only what the drawing shows: no hidden nodes, source names,
  query text or error texts. Notes go along without names when you choose so.
- **Snapshot**, for the organization or the public: the graph as it is now, fixed.

Public links and snapshots need an expiry and the server and organization switches; every
unavailable link shows "This link is not available.". **Administration > Organization > Shares** and **Account >
My shares** list them next to those of dashboards. The rules are in [Sharing](sharing.md).

While an exploration has active public links, saving it needs `dashboards:public`; so does
writing a note while a link shows notes.

## In the Saved list

The **Saved** list ([Saved analyses](saved-analyses.md#the-list)) shows explorations next to
analyses and search templates. The column **Kind** says which is which, and an exploration shows
how many nodes, steps and notes it holds. The **Kind** filter with **Explorations** lists them
alone.

## Limits

Server admins set these limits; an organization may only lower them.

| Limit | Default |
|---|---|
| Explorations per organization (outside the trash) | 2,000 |
| Steps per exploration | 50 |
| Size of one exploration | 2 MB |
| Notes per exploration | 500 |
| Characters per note | 2,000 |

An exploration also keeps at most 50 snapshots that have not expired (a fixed limit, not a
setting). Snapshots of explorations also count against the organization's snapshot limits shared with
dashboards ([Sharing](sharing.md)).

## API

Explorations, notes, snapshots and their links have routes of their own:
[Explorations API](../api/explorations.md).
