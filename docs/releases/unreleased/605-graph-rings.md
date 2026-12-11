## Improved

- Large graph results draw each open group as a ring around its nodes, and the edges between two open groups are bundled into one arc (on by default, in "Gruppen" from a set number of edges).
- A detail control above the canvas (Automatisch, Übersicht, Punkte, Voll) chooses how much of a large result is drawn; Automatisch follows the zoom. When drawing gets slow, the canvas offers to lower the detail; everything stays loaded.
- The reading card shows the label groups as discs that keep their places while they grow.
- After an expired result is read again, "Neu gelesen" says how many nodes it has now and whether that changed, and that everything open before is open again.
- New shortcuts on large results: G opens groups, B goes to the bundles, Backspace closes the open group.

## Checklist for Windows (manual)

- Run a Neo4j or Memgraph query with more than 5,000 nodes, open two groups: each gets a ring, and the edges between them form one bundled arc.
- Zoom out and in: the detail button changes between Übersicht, Punkte and Voll; choose Voll far out and read the note that it needs a closer zoom.
- Leave the result for 15 minutes, open a group: after the new read, "Neu gelesen" shows the node count.
