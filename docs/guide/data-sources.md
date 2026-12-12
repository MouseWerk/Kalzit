English | [Deutsch](de/data-sources.md)

# Data sources

A data source is a connection to a database or service that Kalzit queries. Data sources belong to
an organization. API: [data sources and queries](../api/datasources.md).

## The list

**Data sources** shows a status overview (number of sources, kinds and that all are read-only,
how many are not tested yet, median response time, the slowest, how many are down) and a list you
can search by name or kind, filter by **Status** and sort (**Name A–Z**, **Status, problems
first**, **Last used**, **Last changed**). Kinds are grouped as Tables, Metrics, Documents, Graphs, APIs and
Files.

![The data source list: the status overview, search, status filter, sort and Test all, and five sources with their address, kind, team and sharing, status with the latency of the last 24 hours, use in dashboards and last change](../screenshots/data-sources-light.png)

**Test all** tests every source. A status is **Connected**, **Slow** (answered in 500 ms or more),
**Unreachable**, **Test failed**, **Not tested**, **Dashboards only** (you may not query it) or
**No access**.

**Details** opens a side panel with four tabs:

- **Overview**: kind, result shapes (**Table**, **Documents**, **Graph**), when it was tested,
  and the actions **Open in Explore**, **Test** and **Edit**.
- **Access**: your own access (**Query**, **Query and edit**, **Query, edit and manage access**,
  or **Saved queries in dashboards**) and who has access beyond their role, with **Manage
  access...**.
- **Usage**: the dashboards that use the source, with their queries and the errors of the last day.
- **History**: what happened to the source and who did it.

![The side panel of a SQLite source beside the list: Open in Explore, Test and Edit, the tabs Overview, Access, Usage and History, and the overview with kind, address, result shape, date added, your access and the last connection test](../screenshots/data-source-details-light.png)

Editors and up see and query every data source; viewers see only the sources they are given. The
server checks access on every request.

## Adding a data source

Admins and owners (the `datasources:write` permission) add data sources: **Add data source** in
the list or the **New** menu.

1. **Kind**: cards with the product's logo and a short description, grouped as **Tables (SQL)**,
   **Metrics and search**, **Documents and graphs**, **Files and APIs**; search with "Postgres,
   Mongo, CSV".
2. **Connection**: a name and the settings, in sections (Connection, Authentication, TLS, Limits,
   Behavior).
3. **Test and save**: **Test connection** checks what you entered without saving anything; **Add
   data source** stores it. You can test as often as you like (20 times a minute) and save when the
   result is right, or save first and test later.

![Add data source, step Kind: the kinds as cards with their logos, grouped as tables, metrics and search, documents and graphs, files and APIs, with a search field](../screenshots/data-source-kinds-light.png)

### Connection strings

PostgreSQL, MySQL and MariaDB, and MongoDB can be entered **As a connection string**
(`postgres://user@host:5432/database?sslmode=require`, `mysql://...`, `mongodb://...` or
`mongodb+srv://...`) instead of fields. Fields and string stay in step. A password you paste moves
to the password field and shows only as dots. Anything the string says that has no setting here
is refused rather than dropped.

### Secrets

Passwords and tokens are stored encrypted and never shown again. When you edit a source you can
**Keep stored value**, **Change** or **Remove** a secret. If you change where the source connects
(host, port, user, TLS, URL or path), you have to enter its secrets again: Kalzit never sends a
stored secret to a new target unasked.

### Certificates and plain http

Kalzit checks the certificate of every TLS connection against the computer's trusted
certificates. For a server inside your network with a certificate of your own CA or a self-signed
one, there are two ways:

- **CA certificate** (recommended): paste the certificate of your CA, or the server's own
  self-signed certificate, in PEM form under **TLS**. The check stays on: Kalzit knows it talks to
  your server.
- **Don’t verify certificate**: Kalzit accepts any certificate. The connection is still
  encrypted, but Kalzit no longer checks who is at the other end; anyone who can take over the
  server's address (a wrong DNS entry, a device in the same network) can read the passwords and
  tokens the source sends. Use it only where you cannot get the CA certificate. SQL Server, Neo4j
  and Memgraph call it **Don’t verify certificate (trust the server certificate)**. It is off by
  default, and only a data source admin can turn it on.

When a test fails because of the server's certificate, sources over HTTP, Redis and ClickHouse
(native) offer **Trust this certificate…**: the dialog shows the server, name, issuer, end of
validity and SHA-256 of the certificate. Trusting it keeps exactly this certificate; any other,
even one with a valid CA, then fails with "the certificate has changed", and you trust the new one
after checking it. It is safer than **Don’t verify certificate**, which still wins over it. Like
the switch, it counts as a new host and is recorded in the audit log.

While the check is off, the form shows a warning and the list marks the source with **Certificate
not verified**. Turning the check off or on again is like a new host: you enter the stored
secrets again, and the audit log records it (**Certificate check of a data source turned off**,
**turned back on**). For PostgreSQL and MySQL the switch requires TLS whatever the TLS mode says;
for the kinds with **Use TLS** it needs TLS turned on. The switch is refused where nothing is
encrypted: an `http://` or `ws://` address, or SQL Server, Neo4j and Memgraph with encryption off.

Plain `http://` (and `ws://` for Gremlin) works for every source. Passwords and tokens then cross
the network unencrypted; the form says so next to the URL. Use `https://` wherever the server
offers it.

### Limits on every source

**Query time limit in seconds** (1 to 3600) and **Row limit** for this source; the server-wide
limits (default 30 s and 100,000 rows) are the maximum. A result cut off at the row limit says so.

### Cache

**Cache answers on the server** and **Keep answers for (seconds)** (60 by default): answers are
kept per person and shown again instead of asking the database; **Refresh** always asks it. On by
default for SQL databases, Elasticsearch and the graph databases, off for Prometheus, MongoDB,
files, HTTP APIs and plugins. See [Performance and caching](performance.md).

## Supported kinds

Every kind with a **CA certificate** also has **Don’t verify certificate**, and so do BigQuery,
Snowflake and Databricks for an API or workspace address behind an intranet gateway (see
[Certificates and plain http](#certificates-and-plain-http)).

| Kind | Connection settings | Shape |
|---|---|---|
| PostgreSQL (TimescaleDB included) | Host, Port (5432), Database, User name, Password, TLS mode (auto, disable, prefer, require, verify-ca, verify-full), CA certificate | frame |
| MySQL, MariaDB | Host, Port (3306), Database, User name, Password, TLS mode (auto, disabled, preferred, required, verify_ca, verify_identity), CA certificate | frame |
| Microsoft SQL Server | Host, Port (1433), Database, User name, Password, Encrypt the connection, Don’t verify certificate (trust the server certificate), CA certificate | frame |
| SQLite | Absolute path of the file; opened read-only, only from folders an admin allowed | frame |
| ClickHouse (HTTP interface) | URL (port 8123, or 8443 with TLS), Database (`default`), User name (`default`), Password, CA certificate | frame |
| Google BigQuery | Project ID, Location, Default dataset, Sign-in (service account key or workload identity), Maximum bytes billed per query, API URL | frame |
| Snowflake | Account identifier, User name, Private key (key-pair authentication), Warehouse, Role, Database, Schema, URL (private link) | frame |
| Databricks SQL | Workspace URL, SQL warehouse ID, Catalog, Schema, Sign-in (personal access token or OAuth machine-to-machine) | frame |
| Prometheus (also Mimir, Thanos, VictoriaMetrics) | URL, Basic auth user name and password, Bearer token, CA certificate | frame |
| InfluxDB 1.x, 2.x, 3.x (Flux, InfluxQL, SQL) | URL, InfluxDB version (v1, v2, v3), Organization (2.x), Database or bucket, User name and Password (1.x), API token (2.x, 3.x), CA certificate | frame |
| Loki (LogQL) | URL, Basic auth or Bearer token, Loki org ID (`X-Scope-OrgID`, for multi-tenant setups), CA certificate | documents (log lines), frame (metric queries) |
| Tempo (TraceQL) | URL (port 3200), Basic auth or Bearer token, Tenant ID (`X-Scope-OrgID`, for multi-tenant setups), CA certificate | trace (a trace by id), frame (search results, tag values) |
| Jaeger (query service) | URL of the query service (port 16686), Basic auth or Bearer token, CA certificate | trace (a trace by id), frame (search results, services, operations) |
| Elasticsearch, OpenSearch | URL, Basic auth, API key or Bearer token, CA certificate, Default index or pattern, Time field (default `@timestamp`; empty for no time filter) | documents (hits), frame (aggregations) |
| CSV, JSON, NDJSON file | Absolute path of the file (from a folder an admin allowed for files), File format, CSV delimiter, Decimal mark, "The first line holds the column names" | frame (CSV), documents (JSON, NDJSON) |
| HTTP JSON | URL, Basic auth or Bearer token, Header and value for an API key, CA certificate, Path to the documents in the answer | documents |
| MongoDB | Hosts (comma-separated), "Look up the servers in DNS (mongodb+srv)", Replica set, Database, User name, Password, Authentication database, Use TLS, CA certificate, Response size limit | documents |
| Neo4j, Memgraph (Cypher over Bolt) | Host, Port (7687), Database, User name, Password, Encrypt the connection, trust and CA settings, Node limit (10,000), Edge limit (50,000) | graph |
| TigerGraph 3.10+ and 4.x (GSQL) | GSQL server URL, REST++ URL, Graph, User name, Password, REST++ secret, CA certificate, Approved installed queries, Node and edge limits, Install algorithm queries, Install user, Install password | graph |
| Graphite (graphite-web, carbonapi) | URL, Basic auth user name and password, Bearer token, CA certificate | frame |
| Redis, Valkey (also Redis Stack: JSON, search, time series) | Host, Port (6379), Database number (0), User name (an ACL user, optional), Password, Use TLS, CA certificate | frame, documents (streams, JSON, search hits) |
| Oracle Database | Host, Port (1521), Service name, User name, Password, Use TLS, CA certificate | frame |
| ClickHouse (native protocol) | Host, Port (9000, or 9440 with TLS), Database (`default`), User name (`default`), Password, Use TLS, CA certificate | frame |
| [ArangoDB](arangodb.md) 3.11+ (AQL) | URL, Database (`_system`), User name, Password, CA certificate, Allow a user that may write, Node and edge limits | graph (edges, paths), documents |
| [Gremlin](gremlin.md) (Apache TinkerPop Gremlin Server 3.7+) | WebSocket URL, Traversal source (`g`), User name, Password, CA certificate, Node and edge limits | graph (vertices, edges, paths), documents |
| [Couchbase](couchbase.md) 7.x (SQL++) | Query service URL, User name, Password, CA certificate, Allow a user that may write, Bucket (for the schema) | documents |
| [Jira](jira.md) Cloud, Data Center 10.3+ (JQL) | Deployment, Address, Email and API token (Cloud) or personal access token (Data Center), CA certificate (Data Center), Issues per query, Hide people in worklogs | frame, graph |
| [Zabbix](zabbix.md) 6.4+ (item history) | Zabbix URL, API token, CA certificate | frame |

Every kind ends with the query time limit and row limit. A file's decimal comma and delimiter can
be set or left on automatic; a `.csv`, `.tsv` or `.txt` file reads as CSV, `.json` as JSON and
`.ndjson` or `.jsonl` as NDJSON.

MongoDB does more than return documents. The **Field distribution** panel is counted by the
database over the whole result, not only the loaded page, with the same read-only login. **Live**
on a dashboard or in Explore follows a MongoDB query as its data changes when the deployment has
change streams (a replica set or a sharded cluster) and the time range is fixed; a standalone
server, a view or a range that ends now runs the query again at the dashboard's interval instead,
like every other kind. See [Explore](explore.md#documents) and
[Dashboards](dashboards.md#live-updates).

### ClickHouse

ClickHouse is queried with SQL over its HTTP interface (port 8123, or 8443 with TLS), or over its
native protocol (port 9000, or 9440 with TLS) as the kind **ClickHouse (native protocol)**. Write
the query as for the other SQL sources, with ClickHouse's own syntax
(`FINAL`, `PREWHERE`, `ARRAY JOIN`); the macros (`$__timeFilter(t)`, `$__interval`, ...) and
variables reach ClickHouse as query parameters, never as text. Kalzit sends every query with
`readonly=1`, adds the result format itself and refuses `SETTINGS` and `FORMAT` clauses and table
functions that read files or reach other servers (`file`, `url`, `s3`, `remote`, `mysql`, ...).
Use `--` for comments. Kalzit sends the query time limit as `max_execution_time` and asks the
server to stop a query when Kalzit hangs up. A user whose profile is already `readonly = 1` must
allow these two settings to change (`changeable_in_readonly`), or use `readonly = 2`.

The native protocol works the same way: the same check, `readonly=1` and parameters with every
query, and a query that runs too long or stops at a limit is cancelled on the server. Its client
changes one setting when it connects, so there the user needs `readonly = 2` or only `SELECT`
grants instead of a `readonly = 1` profile.

### Graphite

Graphite (graphite-web, carbonapi) is read over its render API. Write a target as in Graphite,
functions included (`sumSeries(app.*.requests)`, `summarize(app.cpu, '$__interval', 'avg')`); each
series becomes a line, and tagged series keep their tags as labels. The editor suggests the metric
names of the source. Variables may be a part of a path (`servers.$host.cpu`, a list becomes
`{a,b}`) or go inside quotes; outside quotes a value may hold only letters, digits and
`_ - : . # @`. Kalzit calls only Graphite's read endpoints.

### Redis

Redis and Valkey answer one command per query, written as in `redis-cli`: `HGETALL user:42`,
`ZREVRANGE leaderboard 0 9 WITHSCORES`, `TS.RANGE temp $__timeFrom $__timeTo AGGREGATION avg
$__interval`. Only commands that read run; writes, administration, scripts, blocking reads and
`KEYS` are refused before they reach Redis (use `SCAN` to find keys). Values, lists, hashes,
sorted sets with scores, `INFO` and time series become tables; stream entries, JSON documents
(`JSON.GET`) and search hits (`FT.SEARCH`) become documents. The macros are in milliseconds, as
Redis keeps times. A variable fills one argument, never the command; write an argument in single
quotes to keep a `$` as text. The schema lists up to 1,000 keys found with `SCAN`, with their
types. Give Kalzit an ACL user that may only read (`ACL SETUSER kalzit on >...
~* -@all +@read -@dangerous +ping +info +select`).

### Oracle

Oracle Database is queried with SQL and needs no Oracle Client: Kalzit speaks Oracle's network
protocol itself, on Windows and Linux. Enter the **Service name** (such as `FREEPDB1`). Every
query runs in a read-only transaction that is rolled back after; database links (`table@link`),
`q'...'` strings and packages that reach the network or files (`UTL_HTTP`, `UTL_FILE`,
`DBMS_XMLGEN`, ...) are refused. Write the row limit as `FETCH FIRST 100 ROWS ONLY`. Times are read
as UTC. Kalzit does not follow a listener's redirect to another address and does not speak Oracle
native network encryption; turn on **Use TLS** (TCPS), which is recommended: over plain TCP the
login exchange can be downgraded to an older, weaker form. With TLS, Kalzit trusts the **CA
certificate** you enter, or else the public certificate authorities built into Kalzit (not the
system's store). The read-only transaction does not stop a function that writes in an autonomous
transaction, so the login's grants are the real boundary: give it `CREATE SESSION`, `SELECT` on
what it should read and no `EXECUTE` beyond what the queries need. Sequences (`NEXTVAL`,
`CURRVAL`) are refused.

### BigQuery, Snowflake and Databricks SQL

The three data warehouses are queried with SQL over their REST APIs. Each query runs as a job in
the warehouse and costs there, so the query cache is on by default for them and Kalzit cancels a
query it stops waiting for. BigQuery estimates every query in a dry run first and refuses one
above the source's **Maximum bytes billed per query**. Setup, sign-in and the read-only roles to
use are described in [Data warehouses](warehouses.md).

### InfluxDB

Pick the **InfluxDB version**: 1.x answers InfluxQL (and Flux from 1.8 when it is turned on), 2.x
Flux and InfluxQL, 3.x SQL and InfluxQL. 2.x needs the **Organization** for Flux and an
**API token**; 1.x with authentication takes a user name and password; 3.x takes a token, or none
when the server runs without authentication. **Database or bucket** is the default for InfluxQL
and SQL and becomes `v.bucket` in Flux; the schema (measurements, fields, tags) for suggestions is
read from it.

In the query editor choose the **Language** per query. In Flux, `v.timeRangeStart`,
`v.timeRangeStop` and `v.windowPeriod` take the dashboard's time range and interval, as in
InfluxDB's own tools; InfluxQL has `$__timeFilter` and `GROUP BY time($__interval)`; SQL has the
SQL macros. Variables go inside strings (`r.host == "$host"`, `host = '$host'`). Kalzit refuses
Flux that writes (`to`, `wideTo`, in any spelling), imports packages that reach other systems
(`http`, `sql`, `csv`, ...) or imports with an alias, and Flux that names `host` or `token`
(read such a column as `r.host`), and InfluxQL other than one `SELECT` without `INTO` or one
`SHOW`. Series become a time series with one line per series, labelled with their tags.

### Loki

Log queries (`{app="api"} |= "error"`) show one entry per log line with its time, the line and the
stream labels, newest first; **Order** switches to oldest first and **Line limit** (1,000 by
default, at most the row limit) caps the lines. Metric queries
(`sum by (level) (count_over_time({app="api"}[$__interval]))`) answer a time series like
Prometheus. The editor suggests the labels of the last six hours and their values inside a
matcher (`{app="`). For a multi-tenant Loki set the **Loki org ID**; changing it needs the
secrets again, like the URL. **Live** reruns the query at
the dashboard's interval; Loki's own live tail is not used.

### Tempo

Give the URL of Tempo's HTTP API (port 3200, or the query frontend), not the OTLP receiver. A
query is, for now, written as JSON in the query editor:

- a search without a query language, such as `{"service": "shop", "status": "error",
  "minDuration": "250ms"}` (also `operation`, `tags`, `maxDuration`, `limit`; 100 traces by
  default, at most 1,000). It answers a table, one row per trace, and shows the TraceQL Kalzit
  wrote for it;
- TraceQL written by hand, `{"traceql": "{ span.http.status_code >= 500 }"}`;
- `{"traceId": "4bf92f3577b34da6a3ce929d0e0e4736"}` answers that whole trace in the `trace` shape;
- `{"tagValues": "resource.service.name"}` answers the values of a tag as a table, for
  variables.

Variables (`$name`) work in every search field, and in TraceQL only inside quoted strings, as in
PromQL. **Test connection** asks Tempo's echo and tags endpoints; the editor suggests the scoped
tags (`resource.service.name`, `span.http.method`) and the service and operation names. For a
multi-tenant Tempo set the **Tenant ID**. What a trace is and which steps work on it is in
[Traces](traces.md).

### Jaeger

Give the URL of Jaeger's query service (port 16686, the one Jaeger's own UI uses), not the
collector. A query is, for now, written as JSON:

- a search, such as `{"service": "shop", "operation": "checkout", "tags": {"http.status_code":
  "500"}, "status": "error", "minDuration": "250ms"}`; `service` is required, 20 traces by
  default, at most 1,000. It answers a table, one row per trace with its spans, errors and
  services;
- `{"traceId": "0af7651916cd43dd8448eb211c80319c"}` answers that whole trace in the `trace` shape;
- `{"list": "services"}` and `{"list": "operations", "service": "shop"}` answer tables, for
  variables.

`$name` takes a variable's value in any text field. Jaeger's tags `span.kind`, `error`,
`otel.status_code`, `otel.status_description` and `otel.scope.name` become the span's kind,
status and scope; logs become events; references other than the parent become links. See
[Traces](traces.md).

## Read-only

Data sources are read-only. Kalzit rejects queries that change data, in every kind:

- SQL sources accept one `SELECT` or `WITH` statement (parsed, not pattern-matched) and run it in
  a read-only transaction where the engine has one.
- Cypher runs in a read transaction; GSQL is parsed and refused when it writes; MongoDB pipelines
  that write are refused; search, Loki, Tempo, Jaeger and HTTP sources reach only read endpoints
  (never Tempo's or Jaeger's span receivers).
- ClickHouse queries run with `readonly=1`; InfluxDB queries are checked per language (no
  `to()` in Flux, no `INTO` in InfluxQL) and InfluxQL is sent the way InfluxDB runs only reads.
- Redis runs only commands that read, from a list in the server; Graphite is only read through
  its render API; Oracle runs every query in a read-only transaction.
- BigQuery queries run only when BigQuery's dry run calls them a
  `SELECT`; Snowflake and Databricks have no read-only session, so there the role or the Unity
  Catalog privileges are the only real boundary ([Data warehouses](warehouses.md)).
- A query that would change data is refused with a message ("Data sources are read-only").

The settings form still asks for a **read-only login**, and that is the real protection: a
PostgreSQL role with only `SELECT`, a MySQL user with only the `SELECT` privilege, a SQL Server
login in `db_datareader`, a MongoDB user with the `read` role, a Neo4j user with the `reader` role,
TigerGraph's `queryreader`, a ClickHouse user with a `readonly = 1` profile, an InfluxDB token with
only read permissions on its buckets. Kalzit refuses MongoDB logins that may do more and servers without
access control; for Memgraph and TigerGraph it checks the user's rights and refuses a user that
may write (Memgraph Community needs **Allow a user that may write**, where only the query check
protects the data).

For TigerGraph, turn on REST++ authentication (`gadmin config set RESTPP.Factory.EnableAuth true`,
then `gadmin config apply -y` and `gadmin restart restpp -y`); a fresh Community Edition starts
without it, and then REST++ runs any installed query for anyone who reaches it; **Test connection**
warns about that, and the data source page keeps the warning in view. A `queryreader`
cannot read the text of installed queries, so they run only when listed under **Approved
installed queries**; one that TigerGraph marks as changing data is refused even then. The query
editor lists the picked query's parameters with their types, and a parameter without a value takes
the dashboard variable of the same name, as in written GSQL; a value of the wrong type (text for an
`INT`, a number too large) is refused before it is sent. A `queryreader` of TigerGraph 4.2 is
accepted, and its picker lists the graph's installed queries. TigerGraph's own HTTPS needs an
Enterprise license; with the Community Edition put a reverse proxy with TLS in front of REST++ and
the GSQL server and give its CA under **CA certificate**. Kalzit renews an expired login token by
itself.

Graph sources answer in the `graph` shape: Neo4j and Memgraph through Cypher, TigerGraph through
GSQL (`PRINT` of vertex and edge sets becomes the graph; other printed values become a table).
Edges appear only when the query returns them. What you do with the result is in
[Explore](explore.md#graphs) and [Panels](panels.md#graph-panels).

### TigerGraph: explorer, steps and algorithms in the database

**Explorer.** In graph panels the explorer (expanding a node by a click) works with Neo4j and
Memgraph only; with a TigerGraph source the panel says so and opens the node's details. Through the
API (`{"explore": ...}`, [Data sources API](../api/datasources.md)) Kalzit writes the GSQL for a vertex's
neighbours from the graph's schema (vertex and edge types, their directions) and runs it as an
interpreted query with the source's reading user. Undirected edge types are followed in every
direction; a directed one against its direction only through its reverse edge type, so create
edge types `WITH REVERSE_EDGE` if you want to explore them backwards (the answer says which ones
it cannot follow).

**Steps in the database.** Counting vertex types runs in TigerGraph when an interpreted query
prints only vertex sets (`PRINT A, B;`): it counts the whole result, not only what fits the node
limit. Other steps run on the Kalzit server.

**Algorithms.** PageRank, weakly connected components, core numbers, triangles and reachability
run in TigerGraph when Kalzit's own read-only algorithm queries are installed on the graph
(`kalzit_pagerank`, `kalzit_wcc`, `kalzit_kcore`, `kalzit_triangles`, `kalzit_reachable`). They
compute only on the vertices of your result and the edges between them, write nothing, and Kalzit
checks after each run that they saw the same edges as your result; otherwise, and for every other
algorithm, the step runs on the Kalzit server, and its place says why. Without them everything
works as before, on the server.

There are two ways to install them:

- **Kalzit installs them (install access).** Turn on **Install algorithm queries** on the data
  source and give a second TigerGraph user under **Install user** and **Install password**. Only
  data source admins can set these, the password is kept encrypted like every secret, and the
  install access is used for nothing else than installing, updating and removing Kalzit's queries
  and reading their texts; the normal user stays a `queryreader` and runs them. Installing,
  updating and removing go through the API, not a button in the interface:
  `GET /api/orgs/{orgId}/datasources/{id}/tigergraph/algorithms` shows each query's state and the
  exact GSQL an install or a removal would run, with its checksum, and `POST` (install or update)
  or `DELETE` (remove) on the same path runs only the script whose checksum you send
  ([Data sources API](../api/datasources.md#tigergraph-the-install-access-and-kalzits-algorithm-queries));
  both need the right to edit the data source (`datasources:write` or an `admin` grant on it). It
  touches only queries named `kalzit_...` that it installed itself, stops when such a name belongs
  to someone else, keeps a checksum of each query it installed, and does not run a query whose
  text was changed in the database. After a Kalzit update nothing is replaced by itself: queries of
  an older version run on the server until an admin confirms the update through the API (queries
  installed by Kalzit 0.8.3 or 0.8.4 show as `older`). Every install, update and
  removal is in the audit log, as are storing the install access and turning the switch on or off.
- **An administrator installs them.** Replace `MyGraph` in `algorithms.gsql` (in Kalzit's
  repository, `server/src/datasources/tigergraph/`), run it with `gsql` and
  `INSTALL QUERY kalzit_pagerank, kalzit_wcc, kalzit_kcore, kalzit_triangles, kalzit_reachable`.
  Since a `queryreader` cannot read query texts, add the five names to **Approved installed
  queries**; TigerGraph must report that they do not change data.

The install access must be another user that holds `CREATE_QUERY` and `READ_DATA` (and at most
`READ_SCHEMA`, `READ_QUERY`, `DROP_QUERY` and `INSTALL_QUERY`); Kalzit checks its privileges before
every use and refuses one that holds anything more (running queries and writing data or the schema
included), a built-in role such as `designer` or `admin`, or superuser. On TigerGraph 4.x the user
who creates a query owns it and may install and drop it, so `CREATE_QUERY` on the graph is enough
for that; TigerGraph also asks for `READ_DATA` on the graph to create a query that reads vertices of
any type (READ on single vertex types is not enough). As owner, TigerGraph would also let that user
run Kalzit's five read-only queries; Kalzit never runs a query with the install access. For the
graph `social`:

```
CREATE USER
GRANT CREATE ON ALL QUERIES IN GRAPH social TO kalzit_install
GRANT READ ON ALL DATA IN GRAPH social TO kalzit_install
```

(`CREATE USER` asks for the name, `kalzit_install`, and the password.) This works in the Community
Edition too, which has no own roles; in the Enterprise Edition you may grant it to a role instead
(`CREATE ROLE kalzit_installer`, the same `GRANT ... TO kalzit_installer`, then
`GRANT ROLE kalzit_installer ON GRAPH social TO kalzit_install`). Check it with
`SHOW PRIVILEGE ON USER kalzit_install`. The algorithm queries need TigerGraph 4.x.

**Completion.** The GSQL editor completes vertex and edge types with their attributes and the
directions an edge type can be followed in, and GSQL's accumulator types.

### Graph algorithms (Neo4j GDS, Memgraph MAGE)

Cypher may call the graph algorithms of Neo4j Graph Data Science (GDS) and Memgraph MAGE, but only
the ones that read, from a reviewed list; the server checks every query.

- **Neo4j GDS**: the `stream` and `stats` modes of the listed algorithms, such as
  `gds.louvain.stream`, `gds.leiden.stream`, `gds.pageRank.stream`, `gds.betweenness.stream`,
  `gds.wcc.stream`, `gds.nodeSimilarity.stream` or `gds.shortestPath.dijkstra.stream`, also in
  the `alpha` and `beta` tiers, plus `gds.graph.list`, `gds.version` and the functions
  `gds.util.asNode`, `gds.util.asNodes` and `gds.similarity.*`. Refused: the `write` and `mutate`
  modes, `estimate`, and every other `gds.graph.*` procedure, `gds.graph.project` included.
- **Memgraph MAGE**: the `get` procedures that compute without keeping anything, such as
  `community_detection.get`, `community_detection.get_subgraph`, `pagerank.get`,
  `betweenness_centrality.get`, `degree_centrality.get` and `weakly_connected_components.get`.
  Refused: the online modules (`set`, `update`, `reset`), loaders, exporters and `periodic`, and
  `cycles.get` and `node_similarity.*`, whose work grows too fast with the graph. Memgraph does
  not enforce read transactions and does not stop a running algorithm, so start Memgraph with a
  query timeout (`--query-execution-timeout-sec`, 600 by default; lower it for shared servers):
  there, the list is the only limit.
- APOC procedures stay refused, as does any procedure not on the list.

GDS runs on a graph projected into its in-memory catalog. Projecting changes that catalog, which
outlives the read transaction Kalzit rolls back, and a projection can take a lot of memory, so a
query in Kalzit never projects or drops a graph: an administrator projects it in Neo4j (for
example `CALL gds.graph.project('people', 'Person', 'KNOWS')`), and queries in Kalzit name it:

```cypher
CALL gds.louvain.stream('people') YIELD nodeId, communityId
RETURN gds.util.asNode(nodeId).name AS name, communityId ORDER BY communityId
```

The graph is named as text or a `$parameter`, and an optional configuration is written out as a
map (`CALL gds.pageRank.stream('people', {maxIterations: 20})`). Refused: GDS 1.x anonymous
projections (`nodeQuery`, `relationshipQuery`, `nodeProjection`, `relationshipProjection`), which
carry Cypher as text, and the settings `sudo` (turns off GDS's memory check) and `concurrency`,
`readConcurrency`, `writeConcurrency` (GDS's default applies).

`gds.graph.list` shows every query user the configuration of each graph the login can see,
including the Cypher of a Cypher projection. Give Kalzit a login that sees only graphs meant for
it, or keep confidential Cypher out of projections.

**Communities in graph panels.** The panel computes communities in the browser for up to 2,000
nodes. For a larger graph from one Neo4j or Memgraph source, and a viewer who may query that source
(`datasources:query`), it asks the database: Memgraph runs MAGE's
`community_detection.get_subgraph` over the nodes shown; Neo4j runs GDS Louvain on a graph that
Kalzit projects from the nodes shown under a name made for that request and drops right after,
also when the request is given up halfway; one such request runs per source at a time, and a
graph left behind (a broken connection) is dropped by a later request once it is older than the
request time limit plus 10 minutes, so Kalzit servers sharing a database keep each other's graphs.
These queries are fixed in the server, not typed by anyone. Without GDS or MAGE, or without the
right, the panel says that communities are computed up to 2,000 nodes. For Neo4j this needs GDS
2.4 or later, and the user needs the right to run GDS procedures.

## Targets

Sources may point at private networks and localhost. Always refused are Kalzit's own data
directory and database, link-local and cloud metadata addresses, and SQLite or other files outside
the folders an administrator allowed (the server settings **datasources.sqlite_dirs** and
**datasources.file_dirs**). Administrators can restrict sources further to a list of hosts and
networks (**datasources.allowed_targets**). A refused address shows "The server does not allow
connections to this address". Only a data source admin can change where a source connects.

## Testing a connection

**Test connection** in the form checks the settings you entered, saved or not, so you can try a
change before keeping it; on an edited source, a password you leave empty is taken from the saved
source. **Test connection** in the page's header and **Test** in the list's side panel check the
saved source. Either way the source is
reachable, the login works and the login is read-only. A test of unsaved settings follows the same
rules as saving (private networks, Kalzit's own database, folders), and needs the right to change
data sources. It shows the engine and version and the response time
("Connected in N ms"), or the reason for failure. A login with administrator rights (a PostgreSQL
superuser, a SQL Server sysadmin) is reported with advice to use a read-only login.

When the form's last test passed and you save exactly what it tested, the saved source is tested
once more and that result becomes its latest test, so the list shows it as tested right away.

## Default data source

One data source of the organization can be its default: **Make default** in a source's menu in
the list, or **Default data source** in the form, for who may change the source. The list marks
it **Default**. Explore and new panels start with it when no source is chosen, and a Grafana
import proposes it for Grafana's default source. Making another source the default moves it
there; a source in the trash is never the default.

Grafana's addresses lead to the same pages: `/datasources` and `/connections/datasources` to the
data sources, `/connections/datasources/new` to adding one.

## Access per team

Beyond their role, members, teams or roles get access to a single data source with **Manage
access...** (in the side panel or the form): **Can query** (own queries in Explore and panels),
**Can edit** (also change the connection and its settings) and **Can manage** (also decide who has
access). Revoking cuts free queries, tests and schema reads at once. A member who may not see a
source gets "not found". See [Administration](administration.md#roles-and-permissions).

## Trash

**Delete...** moves a data source to the **Trash** (**Data sources** > **Trash**). Dashboards that
use it show an error until you **Restore** it. Only members who may change data sources see the
trash. A source stays in the trash with its stored passwords for 30 days, then it is deleted for
good; a server admin sets the number of days under **Administration > Server > Storage and retention** ("Data
source trash (days)", 1 to 3650). Each row of the trash shows the day its source goes.

**Delete for good...** in the trash removes a data source and its stored passwords and keys for
good, after you confirm. It does not work while a dashboard (also one in the trash) or a library
panel still uses the source; the message says how many, so take the source out of them first. The
deletion is written to the audit log. It needs the right to change where a source connects (a data
source admin). Older versions of a dashboard that used the source still name it: restoring such a
version shows "data source not found" for its panels until you pick another source.

![Add data source, step Connection for PostgreSQL: name, host, port and database, the connection string built from them, and the authentication below](../screenshots/data-source.png)
