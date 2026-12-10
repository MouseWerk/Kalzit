## Improved

- Large results from SQLite data sources are read faster.

## Fixed

- Exports no longer fail with the query time limit when the data source has already answered: the limit covers the queries, as in Explore, and making the file has up to 5 minutes of its own, so large exports also work on a busy server.
