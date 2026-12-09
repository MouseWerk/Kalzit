## Improved

- Graph queries on Neo4j, Memgraph and TigerGraph read up to 100,000 nodes and 500,000 edges
  instead of 10,000 nodes. The answer comes as a stream while the database reads, and a large
  result stays on the server, in memory only, for 15 minutes after its last use.
- A large graph result can be grouped by label and by property, opened group by group and
  searched as a whole on the server. Only the person who ran the query reaches it, and only as
  long as they keep the right to run it.
- When a graph query is cancelled or runs out of time, what was read so far is kept and marked
  as incomplete.
- Server admins set the limits for held graph results in Verwaltung > Einstellungen > Graph:
  nodes, edges and memory per result, memory for all results, results per person and the time
  without access. Organizations may only lower them.

## Checklist for Windows (manual)

- Run a Neo4j or TigerGraph query with more than 10,000 nodes in Explore: the graph is drawn
  and the note says that not all nodes are drawn.
