## Improved

- Graph explorations can be kept: the explorer's steps, the key each label's nodes are found
  again by, and the view (positions, pins, selection, what was hidden, zoom and section) are
  saved as an "Erkundung" next to the saved analyses, in the same folders and with the same
  rights. Opening one runs the stored steps again with the rights of whoever opens it and says
  which nodes were not found again ([Explorations API](../../api/explorations.md)).
- Notes on the nodes of an exploration, bound to the node's key; "Speichern als…" can take them
  along. Snapshots keep the graph of an exploration as it was, for comparing later.
- Verwaltung > Einstellungen > Graph sets how many explorations an organization keeps (2,000),
  the steps per exploration (50), its size (2 MB), the notes per exploration (500) and the
  characters per note (2,000); an organization may only make them stricter.
- The audit log names saving, deleting and restoring explorations, notes and snapshots.
