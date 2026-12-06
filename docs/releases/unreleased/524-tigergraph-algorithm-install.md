## Fixed

- TigerGraph 4.x: Kalzit's algorithm queries (PageRank, connected components, k-core, triangles, reachability) now install on TigerGraph 4.x and run their steps in the database; TigerGraph refused the earlier version with a type check error. Queries installed by Kalzit 0.8.3 or 0.8.4 show as an older version until you confirm the update in the data source.
- TigerGraph 4.x: the install access may also hold `READ_DATA`, which TigerGraph asks for to create the queries (`GRANT READ ON ALL DATA IN GRAPH <graph> TO <user>`, see the data source guide). It still may not run queries or write data or the schema.

## Checklist for Windows (manual)

- With a TigerGraph 4.x data source and an install access holding `CREATE_QUERY` and `READ_DATA`: install the algorithm queries from the data source, run a PageRank step and see it run in the database, then remove the queries.
