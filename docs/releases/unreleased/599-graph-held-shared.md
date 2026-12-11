## Improved

- Public links show large graph results as their groups: visitors see the overview of all nodes, open groups, search the whole result and pull single nodes out. One result is held on the server for all visitors of a link, within the limits for large results; visitors keep the panel's grouping and cannot export.
- Snapshots of a dashboard with a large graph keep what the canvas draws: the overview, the open groups with the bundled edges between them and the pulled-out nodes, not the whole result. Groups that were closed stay closed in the snapshot and say so; inside the organization the note leads to the dashboard.
- A snapshot that would be too large names the open group that makes it fit and offers to save it with that group closed.

## Checklist for Windows (manual)

- Create a public link to a dashboard with a network panel whose query returns more than 5,000 nodes, open it in a private window: the panel shows label groups, "Gruppen" is missing, a group opens and the search finds a node by name.
- Turn public sharing off in Verwaltung > Teilen while the visitor page is open, then open a group: the page shows "Dieser Link ist nicht verfügbar."
- On the dashboard, open one group of the large panel and pull a node out via the search, then create a snapshot and open it: the same groups and nodes are shown; opening a closed group says it was closed when the snapshot was made and offers "Zum Dashboard".
- Lower the snapshot size limit in Verwaltung so the open group does not fit, create the snapshot again: the dialog names the group and "… schließen und speichern" saves it.
