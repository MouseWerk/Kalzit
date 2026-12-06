## Fixed

- The graph explorer now works on TigerGraph sources, as described for 0.8.3: Kalzit writes the
  GSQL for a vertex's neighbours from the graph's schema and runs it with the source's reading
  user. It follows undirected edge types in every direction, directed ones against their direction
  only through their reverse edge type, and says calmly which edge types it cannot follow. **Open
  as a query in Explore** stays with Neo4j and Memgraph.

## Checklist for Windows (manual)

- On a TigerGraph 4.x source, turn on the explorer in a network panel and load the neighbours of
  a vertex; with a directed edge type that has no reverse edge type, the panel names it.
