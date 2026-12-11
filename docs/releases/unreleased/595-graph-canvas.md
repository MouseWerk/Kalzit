## Improved

- Graph panels and Explore read graph queries as a stream: after a moment a card shows the nodes and edges read so far, the largest label groups as they grow, and an Abbrechen button (also Esc). A stopped free query keeps what was read, marked incomplete.
- Large graph results (up to 100,000 nodes and 500,000 edges) stay on the server and appear on the canvas as their groups, with the edges between groups bundled and counted. A group opens in place when it fits the panel's node limit, shows its next level when it does not, and otherwise asks whether to divide it or show its 500 best connected nodes.
- "Gruppen" sets up to three grouping levels: label, or a property for all nodes or one label, optionally by year, quarter or month. The path above the canvas shows what is open and closes everything below a step.
- The search over a large result looks through all of it, not only what is drawn, says which group each hit lies in, and "Zeigen" pulls a single node out next to its group; "Zurück in die Gruppe" puts it back.
- Pattern searches on large graphs are no longer cut at the pattern limit; they read up to the source's limit for large graph results.
- A full memory for large graph results says so in plain words and is not retried on its own; an expired result is read again with a short note, and the view keeps its levels. A lost right to the data source is said plainly, and nothing is read again.
- Closing the tab, cancelling a read or running the query again releases the large result on the server at once; leaving Explore or a dashboard releases it a few seconds later, so viewing a panel alone or going back keeps it. Each copy of a repeated panel keeps its own result.
- The canvas counts groups that are still opening against its limit, and on phones draws at most 5,000 nodes and 25,000 edges; narrowing the window to a phone's closes open groups that no longer fit and says so.
- Filters, the time bar and the data export are not available for large results yet; the panel says so, and pictures can still be exported.

## Checklist for Windows (manual)

- Run a Neo4j or Memgraph query that returns more than 5,000 nodes in Explore: the reading card appears with growing counts, Abbrechen stops it, and the canvas then shows label groups with "unvollständig".
- Run it to the end: open a small group (its nodes appear), open a large one (its next level appears, or the question to divide it or show the 500 best connected).
- Search for a node by name in the large result, press "Zeigen", then use "Zurück in die Gruppe" from its context menu.
- Leave the result untouched for 15 minutes, then open a group: the note says the result expired and Kalzit reads it again.
- With a large result open in Explore and the browser's developer tools on Network (Preserve log), go to Start and wait about ten seconds: a `DELETE …/graph/results/…` request releases the result. On a dashboard, view a large graph panel alone (V) and go back: no new read and no `DELETE`.
