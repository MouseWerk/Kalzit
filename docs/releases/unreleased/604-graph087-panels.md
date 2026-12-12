## Improved

- A large graph result can be read as tables in the panel: its groups as a tree with nodes,
  share and edges inside and leaving each group, and all its nodes, edges and bundles, sorted,
  searched and paged on the server.
- The panel editor has a group "Große Ergebnisse" for network panels: group automatically,
  always or never, the levels to group by, the groups open on load, the node limit and whether
  edges between groups are bundled. They are saved with the panel and apply for everyone.
- What someone opens in a large result (levels, open groups, pulled-out nodes) stays theirs for
  the next visit, goes along in a link they copy within the organization, and is saved with an
  exploration. Report PDFs draw a large graph as the panel's saved groups with the line "4
  Gruppen für 100.000 Knoten".
- Panels on one dashboard with the same query and variables now share one read and one result
  on the server instead of reading the same data twice.

## Checklist for Windows (manual)

- Open a dashboard with a network panel over more than 5,000 nodes; switch the panel to its
  table, open a group in the tree and page through the nodes.
- In the panel editor, set "Große Ergebnisse" to two levels and one group open on load; save
  and reload: the panel opens grouped that way.
- Open a group, reload the dashboard: it is still open. Copy the link, open it in a private
  window after signing in: the same group is open.
