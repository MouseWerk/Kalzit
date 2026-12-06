## Fixed

- TigerGraph 4.2: expanding neighbours, counting them and graph patterns with several edge types no longer fail with "Disjunction of edge types must be enclosed with parentheses".
- TigerGraph 4.x: the install access for Kalzit's algorithm queries needs only the right to create queries on the graph (on 4.x the creator owns its queries); the data source guide shows statements that also work in the Community Edition. Installing the algorithm queries themselves does not work on TigerGraph 4.x yet and follows in the next release; the explorer, steps and patterns work without it.
