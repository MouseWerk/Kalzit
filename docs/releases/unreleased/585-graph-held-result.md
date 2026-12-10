## Improved

- The server can now answer graph queries on Neo4j, Memgraph and TigerGraph as a stream and read
  up to 100,000 nodes and 500,000 edges there. A large result stays on the server, in memory
  only, for 15 minutes after its last use, and can be grouped by label and property, opened
  group by group and searched there. Only the person who ran the query reaches it, and only
  while they keep the right to run it. Explore and the graph panels do not use this yet; they
  work as before until the canvas for large graphs follows.
- Server admins set the limits for held graph results in Verwaltung > Einstellungen > Graph:
  nodes, edges and memory per result, memory for all results, results per person and the time
  without access. Organizations may only lower them.
