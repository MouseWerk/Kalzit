## Improved

- Graph explorations can be kept: in Explore, a Neo4j or Memgraph graph's "Erkundung" menu saves
  the explorer's steps, the key each label's nodes are found again by, and the view (positions,
  pins, selection, what was hidden, zoom and section) as an exploration next to the saved
  analyses. Opening it runs the steps again with your rights and says which nodes were not
  found again.
- Notes on the nodes of an exploration, listed with author and time; "Speichern als…" asks
  whether they come along. Snapshots keep the graph as it was, and the difference to a snapshot
  shows what is new, gone or changed.
- "Gespeichert" has a column for the kind (analysis, search template, exploration) and shows how
  many nodes, steps and notes an exploration holds; the kind filter lists explorations alone.

## Checklist for Windows (manual)

- In Explore, run a Cypher query on a Neo4j source, load a node's neighbours, open "Erkundung" >
  "Erkundung speichern" and save: "Gespeichert" lists it as an exploration with its counts.
- Open it again: the step runs, the view and the zoom come back as saved.
