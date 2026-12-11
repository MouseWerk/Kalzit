## Improved

- Large graph results group by community (Louvain or Leiden) and by what hangs together, next to label and property. Communities run in the graph database's own library where it has one, otherwise in Kalzit with the same results as the "Communities" step; the overview says where each level was worked out. Kalzit asks before it works out communities, and offers community and component levels only to those who may run the "Communities" step on the data source; viewers of a dashboard group by label and property.
- Filters and the time bar work on large graph results: the server counts on the whole result, groups show how many of their nodes match ("31.360 von 78.400"), dimming fades the drawn nodes that do not match, and hiding leaves them out. Edge filters work too; lifetimes and values read as times stay with small results and are named as such.
- "Als Schritt übernehmen" turns the first grouping level, or the filters that a step expresses exactly, into visible steps in the query; where a step would do something else, Kalzit says why. Dimming filters stay a view, as a step would leave their nodes out.
- Large graph results export as GraphML, JSON or CSV of nodes or edges, as the whole result or only what is drawn, and their groups and bundles as CSV. Groups never appear as nodes in a graph file, and a result whose read ended early says "Incomplete" in its GraphML header.
- A snapshot of a large graph keeps its community and component groups with their open groups and pulled-out nodes, and keeps to the panel's stored filters: nodes the panel hides are not in the snapshot. When the groups are not at hand, the snapshot shows the groups by label and says why, on the snapshot and in the dialog.
- Visitors of a public link see a large graph with the panel's stored filters, however many the panel has: the groups, the node and edge counts, the labels named and the result's facts count only what the panel shows, and paths and suggested edges stay away while the panel hides nodes. A panel that hides nodes by a lifetime or a value read as a time says that it cannot show a large result yet, on the public page and in a snapshot, instead of showing what it hides.
- Inspect shows a large result's size, when it was read and how long that took, its memory on the server, its expiry, its grouping and what is drawn, with "Neu lesen" and "Freigeben".

## Checklist for Windows (manual)

- In Explore, run a Neo4j or Memgraph query with more than 5,000 nodes, open "Gruppen" and choose "Community nach Louvain" for level 1 and confirm with "Rechnen": the groups "Community Nr. 1", "Community Nr. 2", ... appear, and the line above the canvas says whether the database or Kalzit worked them out.
- Sign in as a viewer and open a dashboard with a large graph panel: "Gruppen" offers label and properties, no community or component levels.
- Open "Filter", add a filter on a property and switch between Abblenden and Ausblenden: the counts in the groups and "N von M Knoten passen" change; open a group and see the non-matching nodes faded.
- Open "Zeit" on a result with a date property, click a bar and Shift-click another: the groups count only that span.
- Open "Daten exportieren", save "Graph als GraphML" as "Ganzes Ergebnis" and "Knoten als CSV" as "Nur Gezeichnetes"; open both files.
- Group a large graph panel by "Community nach Louvain", open one community and pull out a node of another, then create an internal snapshot: the snapshot shows the same communities, the open one and the pulled-out node.
- Open the panel's Inspect: the large result's facts appear; "Freigeben" releases it and "Neu lesen" reads it again.
