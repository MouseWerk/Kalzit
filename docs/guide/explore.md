English | [Deutsch](de/explore.md)

# Explore

Explore runs free queries without a dashboard, shows the result in a matching visualization, lets
you inspect it and add it to a dashboard. API: [data sources and queries](../api/datasources.md).

![Explore with a SQL query and a time series](../screenshots/explore.png)

Explore needs the `datasources:query` permission (editors, admins and owners have it, and anyone
with query access to a data source). Viewers still see the dashboards shared with them, which run
their stored queries, and open saved analyses to view and run them under **Analyses**
(Auswertungen) in the sidebar ([Saved analyses](saved-analyses.md#the-list)).

## Start from zero

New to the query language of a source? **Start here** shows while the editor is empty: its
starter actions fill in a safe, read-only query, and **Show the query** shows how a starter or
step is written. In the schema list, **Show rows**, **Count** and **Show structure** next to a
table, collection or label do the same for that entry. **Cheat sheet** (Shift+F1, or Ctrl+/ / Cmd+/ outside the editor)
lists the common clauses, macros and variables of the current language, and a failed query comes
with a hint on what to change. Small tips appear once and can be dismissed; turn them off under
**Account** > **Profile and language** > **Preferences** > **Tips** > **Do not show tips**. Examples per source kind:
[Query languages for beginners](query-languages.md).

![Explore with an empty editor: Start here with what the source holds, the table sales picked, the starters with one query shown, and the schema list on the right](../screenshots/explore-start-dark.png)

## Running a query

1. Pick a **Data source**. The last one you used is remembered.
2. Write the query in the editor (CodeMirror). Ctrl+Enter runs it, Ctrl+Space shows suggestions
   from the source's schema (tables, columns, metrics, labels, fields).
3. Press **Run query**. The **Result** tab shows the visualization; **Inspect** shows the result's
   size, the executed query and notes from the server. Beside the tabs stands how much came back
   and how long it took ("312 documents · 18 ms").
   For a graph source (Neo4j, Memgraph, TigerGraph) **Schema** shows the schema as a graph and
   **Plan** the query plan, and a drawn pattern can stand instead of query text
   ([Graph patterns](graph-patterns.md)). With AI turned on,
   Explore can explain and draft queries ([AI](ai.md)).
4. Pick another **Visualization** if you like; types that do not fit the result come last.

Documents get three tabs of their own: **Documents** (the tree), **Schema** (their fields and
types) and **Table (projection)**. The table needs a projection: "Project into a table" adds it as
a visible first step with the top-level fields, and you change its columns under the query.

**Share** copies a link to what is on screen: data source, query, time range, steps and
visualization (a saved analysis without changes is linked by its name instead). The link works
for people in your organization; opening it runs the query, so they need the right to query that
data source, as for any query in Explore.

A query the server would refuse says why before you run it. The time range is the one you set
for Explore; macros below pick it up. Variables and macros never change a query's structure: SQL,
Cypher and MongoDB get them as parameters, PromQL, LogQL, InfluxQL and Lucene as escaped text.
Writing queries are always refused, see
[Data sources](data-sources.md#read-only).

## Live

**Live** beside **Run query** keeps the query you ran current: the server runs it again whenever
its data changes (MongoDB with change streams) or at an interval (every other source, and every
range that ends now), and the result updates by itself. A line above the result says how it
stays current and, if the server refused or ended it, why. Press **Live** again to stop. Live in
Explore needs the right to query the data source, as running the query does; the server checks
it. Pages loaded with **Load more** are dropped when a new result arrives. API:
[live updates](../api/live.md).

## Queries per source kind

| Kind | Query | Result shape |
|---|---|---|
| PostgreSQL, MySQL and MariaDB, SQL Server, SQLite | One `SELECT` or `WITH` statement | `frame` |
| ClickHouse, Oracle, BigQuery, Snowflake, Databricks SQL | One `SELECT` or `WITH` statement in the source's dialect | `frame` |
| Prometheus | PromQL; optional **Instant query** and **Minimum step** | `frame` |
| Loki | LogQL; optional **Instant query** for metric queries | `documents` (log lines), `frame` (metric queries) |
| InfluxDB | Flux, InfluxQL or SQL (3.x) | `frame` |
| Graphite | One target | `frame` |
| Redis | One reading command | `frame` or `documents` |
| Tempo, Jaeger | Search fields or TraceQL (Tempo), or a trace id | `frame` (search), `trace` (one trace) |
| Elasticsearch, OpenSearch | **Lucene** query string or **Query DSL** (JSON); index or pattern, number of hits, time field | `documents` (hits), `frame` (aggregations) |
| MongoDB | **Aggregation pipeline** (stages) or **Find** (filter, projection, sort, limit, skip) on a collection | `documents` |
| CSV, JSON, NDJSON files | No query of its own; the data source names the file and how it is read | `frame` (CSV), `documents` (JSON, NDJSON) |
| HTTP JSON | A **Path** below the source's URL, **Query parameters**, and the **Path to the documents** | `documents` |
| Neo4j, Memgraph | Cypher (reading only) | `graph` |
| TigerGraph | **Write GSQL** (`INTERPRET QUERY ...`) or **Run an installed query** | `graph` |
| ArangoDB | AQL | `documents` or `graph` |
| Gremlin | A traversal | `graph` or `documents` |
| Couchbase | SQL++ | `documents` |

### Macros

Macros take the time range of the dashboard or of Explore:

- **SQL**: `$__timeFilter(column)` (true for rows in the range), `$__timeFrom`, `$__timeTo`,
  `$__interval` (a suggested grouping interval such as `1m`), `$__interval_ms`. Variables are
  written `$name`.
- **PromQL**: `$__interval`, `$__interval_ms`, `$__rate_interval` (four intervals, at least 1m, a
  safe window for `rate()`), `$__range`, `$__timeFrom`, `$__timeTo` (Unix seconds). Variables only
  inside quoted strings, such as `job="$job"`.
- **Cypher**: `$__timeFrom`, `$__timeTo` (UTC DateTime values), `$__timeFromMs`, `$__timeToMs`,
  `$__interval_ms`.
- **Lucene and Query DSL**: `$__timeFrom`, `$__timeTo` (Unix ms), `$__interval`, `$__interval_ms`;
  in Lucene variables become quoted phrases, in Query DSL a macro or variable is written as a
  whole string such as `"$__interval"`.
- **MongoDB**: in a `$match` or filter, `{"$__timeFilter": "ts"}` keeps the time range and
  `"${name}"` stands for a variable.

The editor lists the macros of the current kind next to the query. Every other language and its
macros: [Query languages for beginners](query-languages.md).

### Search sources

Pick an **Index or pattern** (such as `logs-*,-logs-old`; empty uses the data source's index),
the **Query language**, the **Number of hits** (500 when empty) and whether to **Filter by the time
range** with a **Time field**. **Start from a template**: latest documents, count per value
(terms), count over time (date histogram), count per value over time. Aggregations answer a table
with one row per bucket.

### MongoDB

Choose **Collection** and **Query type**. In the pipeline view each stage is JSON, for example
`{ "$match": { "status": "paid" } }`, and can be moved, turned off and previewed (**Preview after
stage N**); **Raw pipeline** shows the whole list. Database types use Extended JSON such as
`{ "$oid": "..." }`. Stages that write (`$out`, `$merge`) are refused by the server. A disabled
stage is not saved with the query.

### Files and HTTP JSON

A file source shows the file, how it is read and its columns. An HTTP JSON source sends only `GET`
requests; its preview shows the request.

### Graph sources

The Cypher editor (Neo4j, Memgraph) suggests labels, relationship types and property keys from
the database; every query runs in a read transaction. Variables reach Cypher as parameters
(`$customerId`). For TigerGraph choose **Write GSQL** for an interpreted query
(`INTERPRET QUERY (STRING name) FOR GRAPH Shop { ... }`) or **Run an installed query** and pick
one of the graph's installed queries; the editor lists its parameters with their types, and a
parameter left empty takes the dashboard variable of the same name. GSQL takes variables only as
declared parameters: `$name` written into GSQL code is refused with a hint. See
[Data sources](data-sources.md#read-only) for the read-only login and the REST++ warning.

## Result shapes

Every result keeps its native shape. Conversions are explicit steps you add.

### Frames

Tables and time series. A time series panel needs a time field and at least one number field.
Pick a table, time series, stat, bar chart or any other [frame panel](panels.md).

### Documents

A `documents` result stays a set of documents. Use the document explorer, schema, field
distribution or document card ([panels](panels.md#documents-panels)). Selecting a value in the
tree, or **Filter by value** next to a common value of the field distribution, adds a filter on
that path to the query as a visible `$match` stage. For MongoDB the field distribution counts the
whole result in the database, not only the loaded documents, and says so: **Across all N
documents of the result** (Über alle N Dokumente des Ergebnisses).

![Explore on a MongoDB collection: the field distribution of the customers' cities, counted over all documents of the result](../screenshots/explore-distribution-dark.png)

For a table, use the explicit projection step:
**Add projection step** names columns by field path (`items.0.price` for an element of an array),
with optional names and types. Remove the step and you get the documents back. A result shows at
most a limited number of documents (**Cut off at N documents**) and **Load more documents** fetches
the next ones (MongoDB, Elasticsearch and OpenSearch, JSON and NDJSON files).

### Logs

Log lines are documents too: **Logs** is a view on the same documents, not a shape of its own and
not a conversion. It reads a time, a text and a level from each document and shows them as lines,
newest first, with the **volume by level** above them. Loki results open on **Logs**; so do
Elasticsearch and OpenSearch hits with a time and a text field. Other document sources offer the
tab when they have a time field and ask once which field is the text. Under **Fields** you see and
change which fields the view reads (**Time field**, **Text field**, **Level field**; Auto says what
it found). Levels are a dot and a word: Critical, Error, Warning, Info, Debug, Trace or unknown.

- **Volume by level** counts the whole time range where the source can count: for Loki, Kalzit runs
  a count query with the same selector and filters beside the lines, and **Inspect** shows it as a
  second query. Elsewhere it counts the loaded lines and says so. Click a level to show only it,
  Ctrl+click to switch one on or off; drag across the bars to choose a time range.
- The bar changes only the view: **Newest first** or **Oldest first**, **Time** (with
  milliseconds, with date, time only, relative or hidden), **Wrap**, **Prettify JSON** and
  **Duplicates** (show, merge equal, compare without numbers, by pattern). Kalzit remembers your
  choice in this browser.
- Click a line, or press Enter, to open its details: the source's labels and the fields Kalzit
  reads from the line (JSON or key=value) or the document. **Filter for** and **Filter out** add
  the filter to the query in its own language and run it, such as `| host = "web-3"` in LogQL or
  `AND host:"web-3"` in Lucene, so you see how it is written.
- A log query loads 1,000 lines unless you set another line limit, at most 5,000. Where the range
  holds more, the list says **The list ends here, not the data.**

### Graphs

A `graph` result stays nodes and edges: the **Network**, **Hierarchy** or **Paths** panel
([panels](panels.md#graph-panels)). Return paths from the query (for example with `shortestPath`)
to use the path panel. In explorer mode a click loads a node's neighbours. An exploration on a
dashboard panel opens here as a Cypher query with **Open as a query in Explore**; it opens unrun,
so you can read it before you press **Run query**.

On Neo4j and Memgraph sources the **Exploration** menu keeps what you explored under a name: the
query, the explorer's steps and the view, with notes, snapshots and sharing. See
[Graph explorations](graph-explorations.md).

![A network of customers, orders and products from Neo4j](../screenshots/graph-network-dark.png)

## Steps

The **Steps and actions** side panel holds analysis steps that work on the results one after the
other: calculated fields, joins, statistics, trend line, moving average, correlation, comparison with
the previous period, group, pivot, sort and the documents projection. The queries stay as they are. See
[Calculated fields and statistics](calculated-fields.md).

In Explore each step is a compact card: its number and name, and under it what it does (the
fields it uses). A click opens it for editing. **Add step** opens the step catalog with a search and a preview; a
step you add opens at once.

### Graph steps

When the query answers a graph, "Add step" offers graph steps first: "Count per label",
"Count per edge type", "Degree distribution", "Shared neighbours" (such as customers who bought
the same products), "Top N by degree", "Degree" (the degree as a node property) and
"Filter subgraph" (these three stay a graph) and "Turn into a table" (nodes or edges with the
properties you pick as rows). Each step shows the shape it reads and makes ("Graph → Table") and
where it runs: "Runs in Neo4j (Cypher)" (or Memgraph) for the first graph step of a Neo4j or
Memgraph query,
which then counts over the whole result, not only the nodes drawn; "Runs on the server" for the
others. "Shapes of the steps" under the list follows the result from step to step. Table steps
such as "Group" become available once a step made a table. The drawing keeps showing the query's
own graph.

The catalog also holds the graph algorithms: centrality, communities, similarity, paths,
structures, link prediction, merging nodes and aggregating along neighbours or paths. They compute
in the database's library or on the Kalzit server and say which, with one sentence about their
result; see [Graph algorithms and paths](graph-algorithms.md).

## Add to dashboard

**Add to dashboard...** puts the query, its data source, the visualization and the steps into a
panel: choose **An existing dashboard** (you may change) or **A new dashboard**, then **Add panel**.
The dashboard's history records the save as "Panel added from Explore".

## Saving

**Save** (Ctrl+S) keeps the query with its steps and visualization as a saved analysis, **Open**
(Ctrl+O) brings one back. See [Saved analyses](saved-analyses.md).

![Explore with a saved analysis open: its name above the toolbar, Save and Open, and the result](../screenshots/explore-saved.png)

## Export

**Export...** downloads the result with all active steps applied, in its own shape: a table as
CSV, Excel or JSON, documents as NDJSON or JSON, a graph as GraphML or JSON; see
[Export](export.md).

## Query history

**History** in the Explore toolbar opens a panel with the queries you ran in Explore.

- It is private to you: nobody else can read it, administrators included. Each organization has
  its own history for you.
- Entries are kept for 30 days, at most 500 per organization. Only successful runs are kept, and
  running the same query again just moves the latest entry to the top.
- The text you typed is stored as typed, including any values in it (an id, an email address).
  Do not put secrets into queries. Results are never stored.
- **Search history** finds entries by their query text, **Filter by data source** keeps one source.
  Entries of a data source you may no longer query are not listed.
- **Load into the editor** puts a query in the editor without running it; **Run again** loads and
  runs it.
- **Delete from history** removes one entry; **Clear history** removes all of them after a
  confirmation and cannot be undone.
