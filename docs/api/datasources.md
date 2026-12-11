# API: data sources and queries

All paths are under `/api`. Conventions (errors, ids, times, `Page<T>`) are in
`docs/ARCHITECTURE.md`. `{orgId}` and `{datasourceId}` are canonical UUIDs; any other value, an id
of another organization, or an id in the trash (except for `restore` and `purge`) answers `404 not_found`.
Without a session every route answers `401 unauthenticated`; a non-member of `{orgId}` gets `404`.

| Method | Path | Access |
|---|---|---|
| GET | `/orgs/{orgId}/datasource-kinds` | member |
| GET | `/orgs/{orgId}/datasources` | member; lists the sources the caller may read or query (`?trash=true`: the trashed ones they may restore, `datasources:write`) |
| POST | `/orgs/{orgId}/datasources` | `datasources:write` (org-wide) |
| POST | `/orgs/{orgId}/datasources/sample` | `datasources:write` (org-wide) |
| GET | `/orgs/{orgId}/datasources/{datasourceId}` | member; `datasources:read` on the source |
| PATCH | `/orgs/{orgId}/datasources/{datasourceId}` | member; `datasources:write` on the source |
| DELETE | `/orgs/{orgId}/datasources/{datasourceId}` | member; `datasources:write` on the source |
| POST | `/orgs/{orgId}/datasources/{datasourceId}/restore` | member; `datasources:write` on the source |
| DELETE | `/orgs/{orgId}/datasources/{datasourceId}/purge` | member; `datasources:write` on the source, with the right to move targets (org-wide write or an `admin` grant) |
| POST | `/orgs/{orgId}/datasources/test` | member; with `datasourceId`, `datasources:write` on that source (a grant is enough), else org-wide `datasources:write` |
| POST | `/orgs/{orgId}/datasources/{datasourceId}/health` | member; `datasources:query` on the source |
| GET | `/orgs/{orgId}/datasources/{datasourceId}/schema` | member; `datasources:query` on the source |
| POST | `/orgs/{orgId}/query` | member; `datasources:query` on each query's source |
| POST | `/orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/query` | member; `dashboards:read` on the dashboard |
| POST | `/orgs/{orgId}/dashboards/{dashboardId}/variables/{name}/options` | member; `dashboards:read` on the dashboard |
| POST | `/orgs/{orgId}/query/variable-options` | member; `datasources:query` on the variable's source |

"On the source" means the org-wide permission of the member's roles, or a grant on that data
source (`query` gives read and query, `edit` adds write, `admin` adds permissions; see the grants
API). Grants are checked on every request, so revoking one cuts free queries, health and schema at
once. With the built-in roles, editors read and query every data source, admins and owners also
create, change and delete them. A member who may not see a source (a viewer without a grant) gets
`404 not_found` for it, an empty list, and `not_found` per query; one who sees it but lacks the
right gets `403 forbidden`. Viewers run queries through dashboards (see below).

Every message these routes answer comes with a stable `reason` code and its `params`; the UI
translates those, and the English `message` is only the fallback. See [Reasons](#reasons).

## Kinds: `GET /orgs/{orgId}/datasource-kinds`

`Page<Kind>` (all kinds in one page, `nextCursor` is `null`), in this order: `postgres`, `mysql`,
`sqlite`, `mssql`, `clickhouse`, `bigquery`, `snowflake`, `databricks`, `prometheus`, `influxdb`,
`loki`, `tempo`, `jaeger`, `elasticsearch`, `file`, `http_json`, `mongodb`, `neo4j`, `memgraph`,
`tigergraph`, `graphite`, `redis`, `oracle`, `clickhouse_native`, `arangodb`, `gremlin`, `couchbase`,
`zabbix`.

```json
{
  "items": [{
    "kind": "postgres",
    "name": "PostgreSQL",
    "shapes": ["frame"],
    "hintKey": "datasources.kinds.postgres.hint",
    "settings": [
      { "name": "host", "labelKey": "datasources.settings.host", "type": "string", "required": true, "secret": false, "target": true },
      { "name": "port", "labelKey": "datasources.settings.port", "type": "number", "required": false, "secret": false, "target": true, "default": 5432 },
      { "name": "password", "labelKey": "datasources.settings.password", "type": "string", "required": false, "secret": true, "target": false },
      { "name": "sslMode", "labelKey": "datasources.settings.sslMode", "type": "select", "required": false, "secret": false, "target": true,
        "options": ["auto", "disable", "prefer", "require", "verify-ca", "verify-full"], "default": "auto" }
    ]
  }],
  "nextCursor": null
}
```

- `type`: `string` (one line), `text` (multi-line, e.g. a PEM certificate), `number` (whole number
  of at least 0), `bool`, `select` (one of `options`). `options` and `default` appear only when set.
- `secret: true` fields are sent in `secrets`, never in `settings`, and are never returned.
- `target: true` fields decide where the stored secrets are sent (host, port, database, user, TLS
  checks, URL, path). Changing one requires sending the secrets again (see Update).
- `hintKey` is the advice shown on the form. Suggested English texts:
  - `postgres`, `mysql`: "Use a login that can only read. Kalzit also runs every query in a
    read-only transaction, but only the database's permissions are a real boundary."
  - `mssql`: "Use a login that can only read (db_datareader). SQL Server has no read-only
    transaction, so the login's permissions are the only real defence; Kalzit's query check is a
    second line."
  - `sqlite`: "The file is opened read-only. It must lie in a directory a server administrator
    allowed."
  - `prometheus`: "Use a token or account that can only query."
  - `clickhouse`: "Use a user whose profile is read-only (readonly = 1) and has a
    max_execution_time. Kalzit also sends every query with readonly = 1 and checks it, but only
    the server's permissions are a real boundary."
  - `bigquery`: "Use a service account with only BigQuery Data Viewer on the datasets and Job
    User on the project; these roles are the real boundary. Kalzit runs every query as a dry run
    first and refuses anything but SELECT."
  - `snowflake`: "Use a user whose default and only role has USAGE on the warehouse, database and
    schemas and SELECT on the tables. Snowflake has no read-only session, so the role is the
    real boundary; Kalzit's query check is a second line."
  - `databricks`: "Use a service principal or token whose Unity Catalog privileges are only USE
    CATALOG, USE SCHEMA and SELECT, with CAN USE on the SQL warehouse. Databricks has no
    read-only session, so these privileges are the real boundary; Kalzit's query check is a
    second line."
  - `influxdb`: "Use a token (or user) that can only read the buckets or databases you want to
    show. Kalzit sends only queries and checks each one, but only InfluxDB's permissions are a
    real boundary."
  - `loki`: "Kalzit sends only read requests. Use credentials that can only query."
  - `elasticsearch`: "Use an account or API key with only the read privilege on the indices
    (and `monitor` on the cluster for the version check). Kalzit sends only searches, counts and
    mapping reads, but only the cluster's permissions are a real boundary."
  - `file`: "The file is only read. It must lie in a directory a server administrator allowed."
  - `http_json`: "Kalzit sends only GET requests. Use a token that can only read."
  - `mongodb`: "Use a login with only the read role on this database. Kalzit refuses logins that
    may do more, and servers without access control."
  - `neo4j`: "Use a user with only read rights (the reader role). Kalzit also runs every query in a
    read transaction, which Neo4j enforces."
  - `memgraph`: "Use a user that may only read (no CREATE, MERGE, SET, REMOVE or DELETE privilege).
    Memgraph does not enforce read transactions, so Kalzit checks the user and refuses one that
    may write, unless you allow it below (needed for Memgraph Community)."
  - `tigergraph`: "Use a user with only the queryreader role. TigerGraph has no read transaction:
    Kalzit checks the user's rights and refuses one that may write, and checks every query's
    text."
  - `graphite`: "Use credentials that can only read, if your Graphite needs any. Kalzit calls only
    Graphite's read endpoints."
  - `redis`: "Use a user that may only run read commands (ACL: -@all +@read -@dangerous). Kalzit also sends only
    commands that read, but only the server's permissions are a real boundary."
  - `oracle`: "Use a login with only CREATE SESSION and SELECT grants. Kalzit runs every query in a
    read-only transaction and checks it, but only the database's permissions are a real boundary."
  - `clickhouse_native`: "Use a user with only SELECT grants, or a profile with readonly = 2.
    Kalzit sends every query with readonly = 1 and checks it, but only the server's permissions
    are a real boundary."
  - `arangodb`: "Use a user with read-only access (ro) on the database and its collections.
    Kalzit refuses one that may write, unless you allow it below, checks every query and lets
    ArangoDB parse it before it runs."
  - `gremlin`: "Kalzit sends only reading traversals as bytecode, never scripts, and asks the
    server to refuse any step that writes (ReadOnlyStrategy). Where your graph database has
    read-only users, use one."
  - `couchbase`: "Use a user with only the query_select and data_reader roles. Kalzit sends only
    SELECT statements as read-only requests and refuses a user that may do more, unless you allow
    it below (needed where the edition has no such roles)."
  - `zabbix`: "Create an API token for a Zabbix user whose role may only read. Kalzit calls only
    apiinfo.version, item.get and history.get."
- Every kind ends with the common fields `queryTimeoutSecs` (1 to 3600) and `maxRows` (at least 1):
  limits for this source; the server-wide limits are the maximum. Then `cacheEnabled` (bool) and
  `cacheTtlSecs` (1 to 86,400, default 60): the [query cache](#query-cache) of this source. The
  default of `cacheEnabled` depends on the kind and is in the kind list: on for `postgres`,
  `mysql`, `sqlite`, `mssql`, `oracle`, `bigquery`, `snowflake`, `databricks` (each run costs money
  there), `elasticsearch`, `neo4j`, `memgraph`, `tigergraph`, `arangodb`, `gremlin` and `couchbase`;
  off for
  `prometheus`, `mongodb`, `file`, `http_json`, `zabbix` and plugin kinds, whose values are often live.

Fields per kind (common fields omitted):

| Kind | Fields (`*` required, `S` secret) |
|---|---|
| `postgres` | `host`*, `port` (5432), `database`*, `user`*, `password` S, `sslMode` (`auto` default, `disable`, `prefer`, `require`, `verify-ca`, `verify-full`; see below), `caCert` (text, PEM) |
| `mysql` | `host`*, `port` (3306), `database`*, `user`*, `password` S, `sslMode` (`auto` default, `disabled`, `preferred`, `required`, `verify_ca`, `verify_identity`; see below), `caCert` |
| `sqlite` | `path`* (absolute path of the file) |
| `mssql` | `host`*, `port` (1433), `database`*, `user`*, `password` S, `encrypt` (bool, default true), `trustServerCertificate` (bool, default false), `caCert` |
| `prometheus` | `url`* (`http(s)://host[:port][/path]`), `basicAuthUser`, `basicAuthPassword` S, `bearerToken` S, `caCert` |
| `clickhouse` | `url`* (the HTTP interface, `http(s)://host[:port][/path]`, usually port 8123 or 8443), `database` (default `default`), `user` (default `default`), `password` S, `caCert` |
| `bigquery` | `project`* (the project the queries run and are billed in; a target field), `location` (such as `EU` or `europe-west3`), `dataset` (default dataset for names without one), `authType` (`serviceAccountKey` default, `workloadIdentity`; a target field), `serviceAccountKey` S (the JSON key file), `credentialConfig` (text: a workload identity federation configuration, `type: external_account` with a file credential source; a target field), `maximumBytesBilled` (bytes; a query reading more is refused), `url` (the API, default `https://bigquery.googleapis.com`) |
| `snowflake` | `account`* (account identifier, such as `myorg-myaccount`), `user`*, `privateKey` S (unencrypted PKCS#8 or PKCS#1 PEM), `warehouse` and `role` (target fields: they decide what the key may reach), `database`, `schema`, `url` (default `https://<account>.snowflakecomputing.com`, for private links) |
| `databricks` | `url`* (the workspace, such as `https://adb-123.4.azuredatabricks.net`), `warehouseId`* (a target field), `catalog`, `schema`, `authType` (`token` default, `oauth`; a target field), `token` S (a personal access token), `clientId` (OAuth, a target field), `clientSecret` S (OAuth) |
| `influxdb` | `url`* (`http(s)://host[:port][/path]`), `version` (`v1`, `v2` default, `v3`), `organization` (2.x), `database` (the database, or the bucket in 2.x), `user` (1.x), `password` S (1.x), `token` S (2.x and 3.x; with a user it is not sent), `caCert` |
| `loki` | `url`* (`http(s)://host[:port][/path]`), `basicAuthUser`, `basicAuthPassword` S, `bearerToken` S, `tenantId` (sent as `X-Scope-OrgID`, a target field), `caCert` |
| `elasticsearch` | `url`* (`http(s)://host[:port][/path]`, no query), `basicAuthUser`, `basicAuthPassword` S, `apiKey` S (sent as `ApiKey <key>`), `bearerToken` S, `caCert`, `index` (default index or pattern), `timeField` (default `@timestamp`; empty: no time filter) |
| `file` | `path`* (absolute path of a CSV, JSON or NDJSON file), `format` (`auto` default, `csv`, `json`, `ndjson`), `delimiter` (`auto` default, `comma`, `semicolon`, `tab`, `pipe`), `decimal` (`auto` default, `point`, `comma`), `header` (bool, default true) |
| `http_json` | `url`* (`http(s)://host[:port][/path][?query]`), `basicAuthUser`, `basicAuthPassword` S, `bearerToken` S, `apiKeyHeader` (a header name such as `X-Api-Key`), `apiKey` S (sent in that header), `caCert`, `documentsPath` (where the documents are in the answer, see below) |
| `mongodb` | `hosts`* (`host`, `host:port` or `[v6]:port`, comma-separated, at most 50), `port` (27017, for hosts without one), `srv` (bool, default false: `mongodb+srv`, `hosts` is one name without port), `replicaSet`, `database`*, `user`, `password` S, `authSource` (default: `database`; with SRV the TXT record's, else `admin`), `tls` (bool; default false, true with SRV), `caCert` (needs TLS), `maxResponseBytes` (at least 1, within the server's limit) |
| `neo4j` | `host`*, `port` (7687), `database` (the server's default database when empty), `user`, `password` S, `encrypt` (bool, default false: Bolt with TLS), `trustServerCertificate` (bool, default false), `caCert`, `maxNodes` (10,000), `maxEdges` (50,000) |
| `memgraph` | as `neo4j`, plus `allowWriteCapableUser` (bool, default false, a target field) |
| `tigergraph` | `url`* (the GSQL server, such as `https://tg.intern:14240`), `restppUrl` (REST++; default `<url>/restpp`), `graph`*, `user`*, `password` S, `secret` S (REST++ secret for tokens), `caCert`, `approvedQueries` (text: installed query names separated by commas or line breaks, a target field), `maxNodes`, `maxEdges` |
| `graphite` | `url`* (graphite-web or carbonapi, `http(s)://host[:port][/path]`), `basicAuthUser`, `basicAuthPassword` S, `bearerToken` S, `caCert` |
| `redis` | `host`*, `port` (6379), `database` (the database number, 0), `user` (an ACL user; empty: the `default` user), `password` S, `tls` (bool, default false), `caCert` |
| `oracle` | `host`*, `port` (1521), `serviceName`* (such as `FREEPDB1`), `user`*, `password` S, `tls` (bool, default false: TCPS, the certificate checked against `host`), `caCert` |
| `clickhouse_native` | `host`*, `port` (9000, or 9440 with TLS), `database` (default `default`), `user` (default `default`), `password` S, `tls` (bool, default false), `caCert` |
| `arangodb` | `url`* (`http(s)://host[:port][/path]`, usually port 8529), `database` (default `_system`), `user`, `password` S, `caCert`, `allowWriteCapableUser` (bool, default false, a target field), `maxNodes`, `maxEdges` |
| `gremlin` | `url`* (`ws(s)://host[:port][/path]`, usually `ws://host:8182/gremlin`), `traversalSource` (default `g`; letters, digits, `_`), `user`, `password` S (SASL PLAIN), `caCert`, `maxNodes`, `maxEdges` |
| `couchbase` | `url`* (the query service, `http(s)://host[:port]`, usually port 8093 or 18093), `user`, `password` S, `caCert`, `allowWriteCapableUser` (bool, default false, a target field), `bucket` (lists only this bucket's collections in the schema) |
| `zabbix` | `url`* (the frontend, `http(s)://host[:port][/path]`, or its `api_jsonrpc.php`), `apiToken` S (sent as `Authorization: Bearer`, Zabbix 6.4 and later), `caCert`, `tlsSkipVerify` |

`sslMode: auto` (PostgreSQL and MySQL) requires TLS when the address the source connects to is
public and prefers it when the address is private, loopback or otherwise local (RFC 1918,
`100.64.0.0/10`, IPv6 unique local and link-local, and the like); the decision is made on the
resolved and checked address, not the name. Required means encrypted without checking the
certificate; `verify-full` / `verify_identity` also check it. A new source that leaves `sslMode`
out gets `auto`, and a change that leaves it out keeps `auto` when the source stores it. A source
stored without `sslMode` (created over the API before 0.6.0) keeps the earlier fallback, TLS
preferred, until a mode is set; sources keep any mode they store.

`tlsPinSha256` (string, a target field) trusts exactly one certificate of the server: its SHA-256
in hex (64 digits; colons and spaces are dropped, stored lowercase). Every other certificate is
refused, also one a CA would vouch for ("the certificate has changed"), and `caCert` does not widen
it; `tlsSkipVerify` still wins over it. It is what "Trust this certificate" sets after a failed
test (`certificate` in the answer of a test). Only the kinds that can use a network profile have
it (every kind over HTTP, Redis and ClickHouse native); kinds with their own driver refuse it
(`settings.tls_pin_unsupported`). Setting, changing or removing it writes
`datasource.tls_pin_set` (with `sha256`) / `datasource.tls_pin_removed`.

`tlsSkipVerify` (bool, default false, a target field) turns the certificate check off: every kind
above with `caCert` has it, and so do `bigquery`, `snowflake` and `databricks` (for a custom API or
workspace URL behind an intranet gateway), except `mssql`, `neo4j` and `memgraph`, where
`trustServerCertificate` is the same switch. The connection stays encrypted, but any certificate is accepted, so the
server is not verified; `caCert` with the server's own CA keeps the check and is the better way
for a private or self-signed certificate. It is a target field: only a data source admin may
change it, and only with every stored secret again (`secrets.resend_on_target_change`), as for a
new host. Off is stored as no value, and both switches compare as on or off, so sending `false`
to a source that never turned it off (or stores `trustServerCertificate: false`) is no change. Turning it on or off writes `datasource.tls_verify_off` / `datasource.tls_verify_on`
(with the `field` name) besides `datasource.updated`, also on create and through provisioning.
PostgreSQL and MySQL then require TLS whatever `sslMode` says (`disable` / `disabled` with it is
`settings.tls_skip_needs_tls`), and so do the kinds with a `tls` switch (MongoDB, Redis, Oracle,
ClickHouse native): with TLS off the switch is refused the same way, as it is with an `http://` or
`ws://` `url` or `restppUrl` and with `encrypt` off (`mssql`, `neo4j`, `memgraph`), so a source
never shows "not verified" on a connection without encryption. Plain `http://` and `ws://` URLs
are accepted for every kind; credentials then travel unencrypted, which the form says.

`maxNodes` and `maxEdges` (at least 1) limit graph answers; both are capped by the row limit
(`maxRows` and the server's `datasources.max_rows`). `allowWriteCapableUser` and
`approvedQueries` are target fields although they name no address: they decide what runs with the
stored secrets, so only a data source admin may change them, and only with the secrets again.

`elasticsearch` covers OpenSearch too; "Test connection" tells which one answered. With several
credentials set, `basicAuthUser` wins, then `apiKey`, then `bearerToken` (`http_json`: basic, then
bearer; the API key header is sent in addition). `file` with `format: auto` reads the file name:
`.csv`, `.tsv` (tab-separated), `.txt` as CSV, `.json` as JSON, `.ndjson` and `.jsonl` as NDJSON;
any other name needs a format (`settings.file_format_unknown`). `apiKeyHeader` may not be
`Authorization`, `Host`, `Accept`, `Content-Type`, `Content-Length`, `Connection` or
`Transfer-Encoding` (`settings.header_name_invalid`).

i18n keys the UI needs: `datasources.settings.<name>` for every field name above plus
`queryTimeoutSecs`, `maxRows`, `cacheEnabled` and `cacheTtlSecs`, and `datasources.kinds.<kind>.hint` for each kind. For
`mongodb`, `maxRows` limits documents. TigerGraph's `url`, `secret` and `graph` use the labels
`datasources.settings.gsqlUrl`, `datasources.settings.restppSecret` and
`datasources.settings.graph`. InfluxDB's `version` and `database` use
`datasources.settings.influxVersion` and `datasources.settings.influxDatabase`. Redis's `database`
uses `datasources.settings.databaseIndex`.

## List: `GET /orgs/{orgId}/datasources`

Query: `limit` (1 to 200, default 50), `cursor` (the previous page's `nextCursor`), `trash`
(`true` lists the trash). Unknown parameters are a `validation` error. Newest first. The list
holds exactly the sources the caller can open or query; the trash holds exactly those they can
restore (`write` on the source, which needs the source to be visible to them: a role with
`datasources:write` but neither read nor query sees only the sources a grant shows it).

```json
{ "items": [{ "id": "0199…", "name": "Umsätze", "kind": "postgres", "createdAt": 1800000000000,
              "access": { "read": true, "query": true, "write": false, "permissions": false, "changeTarget": false } }],
  "nextCursor": null }
```

Items in the trash also carry `deletedAt` and `purgeAt`, when the hourly job deletes them for
good at the earliest: `deletedAt` plus the days of `datasources.trash_retention_days` in force
when it was deleted, or the current setting when that is longer. `access` is described under [Access](#access).
`isDefault` is true for the organization's [default data source](#default-data-source).

Live items the caller may read (`read`) also carry the list's columns. Nothing here opens a
connection; the page's reads take a fixed number of queries whatever its size.

| Field | Meaning |
| --- | --- |
| `address` | Where it connects, from the settings: `url` without login, query and fragment; else `host[:port]` or `hosts`, with `/database` or `/graph`; else `path`. Absent for kinds without one. |
| `tlsSkipVerify` | `true` when the certificate check is turned off (`tlsSkipVerify` or `trustServerCertificate`); absent otherwise. |
| `lastTest` | The stored last test, as under [One data source](#one-data-source); absent until one ran. |
| `latency` | `[{ "at": <hour start>, "ms": <median> }]`: the hours of the last 24 in which queries ran in the source, oldest first, from the usage counts (empty while usage recording is off). |
| `lastUsedAt` | The start of the last hour a query ran (within the usage retention). |
| `usedIn` | How many live dashboards the caller may see use the source in their current version. |
| `updatedAt` | When the source last changed. |
| `updatedBy` | The name of who made the last change (create, update, restore) as the audit log keeps it. |
| `teams` | `[{ "id", "name", "level" }]`: the teams with a grant on the source, by name; only for callers with `teams:read`. |

## Several at once: `POST /orgs/{orgId}/datasources/bulk`

`{ "action": "delete" | "restore", "ids": ["0199…", …] }` with 1 to 100 distinct ids: moves the
sources to the trash or brings them back, in one transaction (all of them or none). Each source
needs what the single change needs (`write` on it; a hidden or missing one answers `not_found`,
a restore whose name is taken `conflict`). Each change is audited as the single one
(`datasource.deleted`, `datasource.restored`) with `{ "bulk": <count> }` as its summary. Answers
`{ "count": 2 }`. Sharing several sources is one grant per source (`POST /orgs/{orgId}/grants`).

## Usage of a source: `GET /orgs/{orgId}/datasources/{datasourceId}/usage`

`read` on the source. The live dashboards the caller may see that use it (by title), and its
queries, failed queries and hourly median latency (as `latency` above) of the last 24 hours:

```json
{ "dashboards": [{ "id": "0199…", "title": "Umsatz", "updatedAt": 1800000000000 }],
  "queries": 1204, "errors": 3, "latency": [{ "at": 1800000000000, "ms": 12 }] }
```

## History of a source: `GET /orgs/{orgId}/datasources/{datasourceId}/history`

`write` on the source or `audit:read` (who did what is the audit log's). The newest 50 audit
entries about it (its changes and its grants), each
`{ "id", "action", "actorName"?, "at" }` (`id` is the audit entry's), in one page. The entries' details stay in the audit log for
who may read it (`audit:read`).

## Status of the sources: `GET /orgs/{orgId}/datasources/status`

Every member; for the start page's "Data source status" and "Hints". The live sources the caller
may read or query (as the list), newest first, at most 200, in one page (`nextCursor` is `null`).
Each holds `id`, `name`, `kind`, `lastTest` as under [One data source](#one-data-source)
(omitted until a test ran, and for callers who may query the source without reading it) and, only on
sources the caller may change (`write`), `unused`: whether no dashboard and no library panel
refers to it. No connection test runs here.

```json
{ "items": [{ "id": "0199…", "name": "Umsätze", "kind": "postgres",
              "lastTest": { "ok": false, "warnings": [], "testedAt": 1800000000000, "latencyMs": 3000,
                            "failingSince": 1799400000000 },
              "unused": false }],
  "nextCursor": null }
```

## One data source

`Datasource`, as answered by `GET`, `POST` (201), `PATCH` and `restore`:

```json
{
  "id": "0199…",
  "name": "Umsätze",
  "kind": "postgres",
  "settings": { "host": "db.intern", "port": 5432, "database": "shop", "user": "leser", "sslMode": "verify-full" },
  "secrets": { "password": { "set": true } },
  "createdAt": 1800000000000,
  "updatedAt": 1800000000000,
  "access": { "read": true, "query": true, "write": true, "permissions": true, "changeTarget": true }
}
```

`secrets` lists only the secret fields that have a value. `deletedAt` appears only in the trash.
`isDefault` says whether it is the organization's [default data source](#default-data-source).
`lastTest` (omitted until a test ran) is the last Test connection of the stored source, for
everyone who may read it: `{ "ok": true, "warnings": [{ "reason": ..., "params"?: ..., "message":
... }], "testedAt": 1800000000000, "latencyMs": 12, "failingSince"?: 1799990000000 }`.
`latencyMs` is how long the test took (absent for tests kept before 0.6.0); `failingSince`, only
on a failed test, is when the first of the failed tests since the last passing one ran. Each test
replaces it; a change of settings or secrets drops it (a rename keeps it), and a test that ran on
the settings before a change saved meanwhile is not kept. It holds no secrets:
warnings are scrubbed like every answer.

### Access

`access` (type `DatasourceAccess`, generated) says what the caller may do on this source, from
their roles and grants together, by the same rules the routes check. List and detail answers
agree; the list computes it for all rows at once.

| Field | True when the caller holds | Allows |
|---|---|---|
| `read` | `datasources:read` on the source (role, or any grant) | `GET` of the source: name, kind, settings without secrets |
| `query` | `datasources:query` on the source (role, or any grant) | free queries (`/query`, Explore), Test connection (`/health`), `/schema` |
| `write` | `datasources:write` on the source (admin roles, or an `edit` or `admin` grant) | `PATCH` of the name, non-target settings, limits and secrets; `DELETE` (trash) and `restore` |
| `permissions` | `datasources:permissions` on the source (admin roles, or an `admin` grant) | managing the source's grants |
| `changeTarget` | `write`, and also the org-wide `datasources:write` (the caller's role) or `datasources:permissions` on the source | changing `target` fields (host, port, database, user, TLS, URL, path), with the secrets that go with them (see Update) |

`changeTarget` is exactly the rule `PATCH` applies to target changes. It differs from
`permissions` in both directions: a custom role with the org-wide `datasources:write` but without
`datasources:permissions` may change targets but not manage grants, and one with
`datasources:read` and `datasources:permissions` but without write manages grants but cannot
change the source at all. An `edit` grant gives `write` without `changeTarget`. On a source the
caller cannot see, every flag is false. A test compares these flags with the routes' answers for
192 combinations of roles, team roles and grants.
Creating a source needs the org-wide `datasources:write` (the caller's role, not `access`).

### Create: `POST /orgs/{orgId}/datasources`

```json
{ "name": "Umsätze", "kind": "postgres", "settings": { ... }, "secrets": { "password": "..." } }
```

`settings` defaults to `{}`, `secrets` to `{}`. Unknown body fields are rejected. Answers `201`.

### Sample data: `POST /orgs/{orgId}/datasources/sample`

```json
{ "name": "Beispieldaten" }
```

Adds Kalzit's built-in sample database as an ordinary `sqlite` source, so a new installation has
something to explore. The UI sends the name in the user's language. The database is a small,
made-up shop that is part of the server (`server/src/datasources/sample.sql`, the same rows on
every server): `regions` (6), `products` (12), `customers` (40) and `orders` (600, `ordered_at`
a `DATETIME` from 2025-07-01 to 2026-06-30, usable as the time column of a time series). The file
is made on the first call at `<data folder>/samples/kalzit-sample.sqlite` (built under a
temporary name and renamed when complete) and used as it is afterwards. Unknown body fields are
rejected.

- Creating goes through the same checks, target rules and audit as `POST /datasources`; the
  stored `settings.path` is the file's canonical path. Answers `201` with the data source, as
  `POST /datasources`. Audit `datasource.created` with `"sample": true` in the summary.
- When a source of the organization that is not in the trash already opens the sample file,
  that one is answered with `200` instead of a second; the name in the body is then ignored.
- A name that is taken gets " 2", " 3" and so on appended (`409 conflict`, reason
  `datasource.name_taken`, only if none of the first 100 is free).
- It is deleted, restored and purged like any other source. The file stays in the data folder.
- Errors: `validation` `name`, `403 forbidden` without the org-wide `datasources:write` (viewers
  and editors with the built-in roles).

### Update: `PATCH /orgs/{orgId}/datasources/{datasourceId}`

```json
{ "name": "Neu", "settings": { ... }, "secrets": { "password": null, "bearerToken": "..." },
  "expectedUpdatedAt": 1800000000000 }
```

All fields optional. `settings`, when present, replaces all settings. Per secret field: absent =
keep, `null` = remove, string = set. A patch that changes nothing answers the data source as is.

`expectedUpdatedAt` is the `updatedAt` the client last read. When the stored source was changed
since, the answer is `409 version_conflict` with the stored data source as `current`, and nothing
is written. It is required whenever the patch has `settings` or a non-empty `secrets`
(`422 validation` on `expectedUpdatedAt` otherwise); a rename alone may leave it out and applies
to the source as it is stored. In every case the server writes only over the row it checked
(target change, secrets to send again), so a concurrent change answers the same conflict instead
of pairing one host's password with another host.

Changing a `target` field (for example `host`, `port`, `user`, `sslMode`, `url`, `path`) needs
the org-wide `datasources:write` or an `admin` grant on the source; an `edit` grant may change the
name, the other settings and the limits, and re-enter secrets, but answers `403 forbidden` for a
target change. When the patch changes a `target` field,
every secret that is stored must be in the same patch, either with its value again or with `null`.
Otherwise the answer is `422 validation` with `field` naming the secret, so a stored password is
never sent to a new host without being entered again.

### Default data source

`PUT /orgs/{orgId}/datasources/{datasourceId}/default` with `{ "default": true }` makes the
source the organization's default data source and answers it; the source that was the default
stops being it. `{ "default": false }` takes it away, so the organization has none. It needs
`write` on the source (see [Access](#access)); a source in the trash answers `404`. Explore and
new panels start with the default when no source is chosen, and a Grafana import maps
Grafana's default source (`default`) to it unless the request maps it. An organization has at
most one default; moving it to the trash takes it away, and restoring does not bring it back.
The change is audited as `datasource.updated` with `changed: ["default"]` and, when it replaced
another source, `replaced` (that source's id). It is an organization setting outside provisioning
files, so it may also be set on a source a set manages. The Grafana import maps `default` only
when the importer may query the default source.

### Delete and restore

`DELETE` moves the data source to the trash and answers `204`. `?expectedUpdatedAt=` works as
in `PATCH`: a source changed since answers `409 version_conflict` with it as `current`. `POST .../restore` brings it back
(`404` when it is not in the trash).

`DELETE .../purge` deletes a source in the trash for good and answers `204`. It cannot be undone,
so it needs `datasources:write` on the source and the right to move targets: the org-wide write
or an `admin` grant, not an `edit` grant (`403`, reason `datasource.purge_forbidden`). Restore and
purge exclude each other: whichever comes second answers `404` (restore) or `409` (purge), and a
purge that finds the source restored deletes nothing. It removes the stored secrets, the grants on
the source and the Explore history of its queries, and writes the audit event
`datasource.purged` (name and kind, nothing else). It refuses with `409 conflict`:

- `datasource.not_in_trash`: the source is live; delete it first.
- `datasource.in_use` (`dashboards`, `libraryPanels`, `alertRules`): the current version of that many dashboards
  (the trash included, they can come back), library panels or alert rules still refer to the source. Take it
  out of them first; nothing is changed. The answer counts and does not name them, since the
  caller may not see every dashboard.

After a purge the source is gone: `restore` and a second `purge` answer `404`.

A source that has been in the trash for `datasources.trash_retention_days` (server setting,
default 30, 1 to 3650; [settings](settings-dashboards.md#settings)) is purged the same way by an
hourly job: the same checks in one transaction, audited without an actor (`trashDays` in the
summary is the retention it ran with). The retention is fixed when a source is deleted: a
shorter setting applies only to sources deleted afterwards (nothing already in the trash goes
sooner, and undoing the change changes nothing), a longer setting extends the sources already in
the trash as well. Sources deleted before the setting existed keep 30 days. A source still in use by a dashboard or
library panel is skipped (with a warning in the log) and stays in the trash until it is no longer
used, so deleted credentials are not kept forever and nothing in use goes.

### Errors when saving

Each row's `reason` is in [Reasons](#reasons) (`settings.*`, `secrets.*`, `target.*`,
`request.*`, `datasource.*`).

| Status, code | When | `field` |
|---|---|---|
| `422 validation` | name empty or longer than 100 characters, unknown kind, unknown setting, wrong type, missing required field, secret sent in `settings`, unknown secret, port outside 1..65535, host with credentials, SQLite path not absolute, URL with credentials, query or fragment, `caCert` without a PEM certificate | the field name: `name`, `kind`, a settings field name such as `host`, `settings` (unknown setting), `secrets` (unknown secret) |
| `422 datasource_target_blocked` | the target is refused: SQLite file outside `datasources.sqlite_dirs`, in Kalzit's data folder (except its `samples` directory), Kalzit's own database, Kalzit's configuration file, TLS certificate or key, systemd's `$CREDENTIALS_DIRECTORY`, a file with more than one name (a hard link), missing, or a network path (every SQLite refusal has the same message, so it does not tell whether a file exists); a CSV or JSON file outside `datasources.file_dirs` (the same rules and the same single message); a link-local or cloud metadata address (`169.254.0.0/16`, `fe80::/10`, `100.100.100.200`, `168.63.129.16`, `192.0.0.192`, `fd00:ec2::254`, `fd20:ce::254`, also as IPv4-mapped, IPv4-translated or IPv4-compatible address, through NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 or Teredo, and with an IPv6 zone); a host outside `datasources.allowed_targets` (when set) | `path`, `host` or `url` |
| `409 conflict` | another data source in use has this name (also when restoring) | `name` |
| `409 version_conflict` | `expectedUpdatedAt` is older than the stored source, or another change was saved while this one was checked; `current` holds the stored source | |
| `422 validation` | MongoDB: the login may do more than read, or the server has no access control (see [MongoDB](#mongodb-a-pipeline-or-find)) | `user` |
| `422 datasource_target_blocked` | MongoDB: a host the SRV records or the driver name is refused | `hosts` |

Name resolution happens when connecting, so a host name that resolves to a refused address is
reported by the query, health and schema routes, not when saving. MongoDB is the exception: when
its settings or secrets are saved, Kalzit connects (waiting at most 4 seconds for a server) and
checks the login's privileges; a refused target or a login that may write refuses the save. A
server that cannot be reached, or a wrong password, does not stop the save; the check runs again
on every connect.

### Connections and targets

- Kalzit resolves a host name once, checks the address and connects to that address; the name is
  used for TLS. Exception: PostgreSQL `verify-full` and MySQL `verify_identity` need the driver to
  connect by name (the drivers check the certificate against the host they connect to and have no
  separate TLS name). There the name is resolved and checked again right before every new pooled
  connection; an address change between that check and the driver's own lookup could only reach
  a server holding a valid certificate for the name.
- Data source HTTP traffic (Prometheus, Elasticsearch/OpenSearch, HTTP JSON, TigerGraph) never
  uses a proxy; `HTTP_PROXY` and similar variables are ignored. A proxy would resolve names
  itself, past the target check. A URL with a user name or password, also as a redirect target,
  is refused (`target.url_credentials`). Redirects are followed up to five times, each target
  checked like the first (Elasticsearch/OpenSearch and HTTP JSON also check each against their
  own rules, see below; TigerGraph follows none); a
  redirect to another origin drops the `Authorization` header and every other credential header
  (the HTTP JSON API key). A 307 or 308 redirect repeats a search with its body; any other
  redirect continues as a GET without body.
- The samples directory `<data folder>/samples` is the one place in Kalzit's data folder
  a SQLite source may open, also when `datasources.sqlite_dirs` is empty. It is decided by the
  canonical path: a symlink or junction in it that leads to Kalzit's own database or elsewhere in
  the data folder is refused, and a `samples` that is itself a link out of the data folder
  is no samples directory. Every other rule (own database, Kalzit's own files, hard links, missing
  files) holds there too. File sources never read it.
- File sources (`file`) follow the SQLite rules within their own directories
  (`datasources.file_dirs`, empty by default): the path is checked as written and again after
  symlinks and junctions are resolved, Kalzit's data folder and database are always refused,
  network paths only when an allowed directory is one, and a missing file answers like a refused
  one. The SQLite and file directory lists are separate: a directory allowed for SQLite does not
  open CSV files.
- When Kalzit itself runs on PostgreSQL, every PostgreSQL source is checked after connecting to make
  sure it is not Kalzit's own database (`pg_control_system()` and `current_database()`). Servers
  that speak the PostgreSQL protocol but lack `pg_control_system()` (several compatible engines)
  are then refused.
- MongoDB: the driver resolves names and connects on its own, also to the replica set members and
  SRV targets a server names. All of its connections go through a SOCKS5 relay inside Kalzit on
  the loopback interface (random credentials per source, so no other local process can use it),
  which resolves and checks every name and connects to the checked address; TLS runs end to end
  with the real host name. Queries only go to the primary, a `mongos` or the one server of a
  direct connection, and so do the commands Kalzit sends itself (`connectionStatus`, `hostInfo`,
  `buildInfo`, `listCollections`, `listIndexes`). A deployment whose topology names a Unix socket
  path as a member (only Unix systems read such an address as a socket) is refused as a whole with
  `mongodb.socket_member`; the driver's monitor may still have sent its handshake (`hello`) there
  once, which the systemd setting `RestrictAddressFamilies` (docs/ARCHITECTURE.md) prevents.
  Kalzit's own database is
  never MongoDB, so for MongoDB the address rules are what applies.
- The block list holds the link-local range (which contains the usual cloud metadata address
  `169.254.169.254`) and AWS's IPv6 metadata address. Alibaba Cloud's metadata service
  (`100.100.100.200`) lies in the carrier-grade NAT range used by private networks and is not
  blocked; on Alibaba Cloud, restrict sources with `datasources.allowed_targets`.

## Test connection: `POST /orgs/{orgId}/datasources/{datasourceId}/health`

Body: none or `{}`. Always `200`, also when the source fails:

```json
{ "ok": true, "reason": "health.connected", "params": { "engine": "PostgreSQL", "version": "17.2" },
  "message": "PostgreSQL 17.2", "latencyMs": 12 }
{ "ok": false, "reason": "source.auth_failed", "params": { "detail": "password authentication failed for user \"leser\"" },
  "message": "the data source refused the login: password authentication failed for user \"leser\"", "latencyMs": 40,
  "code": "datasource_error" }
```

- `reason` and `params` are what the UI shows (see [Reasons](#reasons)); `message` is the English
  fallback. `params` is omitted when empty.
- `warnings` (omitted when empty): what works but needs attention, each with `reason`, `params`
  and `message`; the test still passed (`ok` true) and saving stays allowed. The UI keeps them in
  view on the data source page as a quiet notice (from `lastTest`, see above). So far only
  `tigergraph.auth_disabled`: REST++ answers a request without a token (`GET <restppUrl>/version`,
  sent like every TigerGraph request without following a redirect; a redirect or an error counts
  as refused), so its authentication is off.
- When `ok` is true, `reason` is `health.connected` (`engine`, `version`, and `edition` for the
  graph kinds when the server tells it), `health.connected_write_capable` (Memgraph with
  `allowWriteCapableUser`: the user may write),
  `health.connected_read_only` (SQLite: the file is opened read-only), `health.prometheus_answered`
  (`engine`) or `health.connected_admin_login` (`engine`, `version`: the login has administrator
  rights, PostgreSQL superuser or SQL Server sysadmin; the text should advise a read-only login).
  Elasticsearch and OpenSearch answer `health.connected` with `engine` `Elasticsearch` or
  `OpenSearch` and the cluster's version, read from `GET /`; a login that may not read that (403)
  but may count the default index answers `health.search_answered`. Files answer
  `health.file_readable` (`format`: `CSV`, `JSON` or `NDJSON`, `bytes`), HTTP JSON
  `health.http_json_answered` (`status`) after a GET of the source's URL that answered JSON.
  MongoDB answers `health.connected` (`engine` `MongoDB`) after the privilege check (run again on
  every test, also with a client built earlier) and a read of
  the database's collections; a login that may do more than read answers `ok: false` with
  `mongodb.login_not_read_only` or `mongodb.access_control_off`.
- `code` (only when `ok` is false) is `datasource_error`, `datasource_target_blocked` or
  `query_timeout`, with the failure's reason.
- Messages and params never contain secrets.

## Testing before saving: `POST /orgs/{orgId}/datasources/test`

Tests what the add or edit form holds without storing anything. With `datasourceId` it needs
`datasources:write` on that source (an `edit` grant is enough, as for saving it); without, the
org-wide `datasources:write`, as adding a source. Body:

```json
{ "kind": "postgres", "datasourceId": "...", "settings": { "host": "db.internal", "database": "shop" },
  "secrets": { "password": "..." } }
```

- `kind` and `settings` are validated like `POST` does. `datasourceId` (an edit) names the stored
  source: it must be of that `kind`, `settings` may then be left out to test the stored ones, and
  `secrets` follows `PATCH` (a field left out keeps the stored secret, `null` removes it, a string
  sets it). Without `datasourceId` a `null` secret is simply not set.
- The answer is the one of "Test connection" above (`200`, `ok` true or false), from the same
  probe on a connection that is used once and not cached. Nothing is stored, no audit event is
  written, and the request body is never logged. Messages and params are scrubbed of the secrets,
  also of what the upstream repeats of them.
- The target rules are the ones of saving: a refused target (private network rules, Kalzit's own
  database and data folder, SQLite and file folders, metadata addresses) answers
  `422 datasource_target_blocked` with `field`, the same as `POST` would, and nothing is
  contacted. An edit that moves a target with stored secrets must send them again, and needs the
  right to move targets (`secrets.resend_on_target_change`, `datasource.target_change_forbidden`), so
  a test cannot send a stored password to a new host.
- Limited to 20 tests per minute per user and per client address within the organization
  (`429 rate_limited`, reason `datasource.test_rate_limited`, with `Retry-After` and
  `retryAfterSecs` as in docs/api/access.md), since it can reach any address the rules allow. Tests of stored sources (`.../health`) are not counted.
- The right is checked before the limit is counted, so members who may not test cannot use up
  the limit of those who may. A refusal never repeats a login typed into a URL (`user:password@`
  becomes `***@`).
- Every test is logged (info) with user, organization, kind and target host, never a secret. A
  body that cannot be read is refused with `request.body_invalid` without repeating any of it.
- Like a saved source's test, the answer and its latency tell whether a host and port answer.
  That is accepted: the route needs `datasources:write`, and private networks are allowed targets.
- `datasource.kind_changed` (`422`): `datasourceId` is of another kind than `kind`.
- After a failed test of a kind that can trust one certificate (`tlsPinSha256`, below), the
  answer carries `certificate: { server, sha256, subject, issuer, notAfterMs }` when the server's
  certificate is what failed: read once through the source's way out (its network profile), and
  only when neither the computer's certificates nor `caCert` accept it. Reading it trusts nothing.

## Schema: `GET /orgs/{orgId}/datasources/{datasourceId}/schema`

SQL kinds:

```json
{ "kind": "tables", "tables": [{ "schema": "public", "name": "bestellungen", "columns": [{ "name": "menge", "type": "integer" }] }] }
```

`schema` is omitted for SQLite. Prometheus:

```json
{ "kind": "metrics", "metrics": ["up", "http_requests_total"], "labels": ["instance", "job"] }
```

ClickHouse answers `tables` from `system.columns` of the source's database (at most 20,000
columns). BigQuery, Snowflake and Databricks answer `tables` from `INFORMATION_SCHEMA.COLUMNS`
(at most 20,000 columns): BigQuery of the source's `dataset`, else of every dataset in its
`location` (default `US`); Snowflake and Databricks of every schema of the current database or
catalog except `INFORMATION_SCHEMA`. InfluxDB answers `tables` for the source's `database`: one table per measurement with
its fields (type `float`, `integer`, `string`, `boolean`) and tags (type `tag`), read with
`SHOW FIELD KEYS` and `SHOW TAG KEYS` (1.x and 2.x) or from `information_schema.columns` (3.x);
no tables without a database. Loki answers the stream labels of the last six hours and the values
of the first 50 labels (at most 200 each):

```json
{ "kind": "labels", "labels": ["app", "level"], "values": { "app": ["api", "web"], "level": ["error", "info"] } }
```

Elasticsearch and OpenSearch: the indices matching the source's `index` (all when it is empty),
by name, without hidden ones (starting with `.`), at most 1,000, with their mapped fields (object
fields as dotted paths, multi-fields as `name.sub`, at most 5,000 per index) and the mapping type:

```json
{ "kind": "indices", "indices": [{ "name": "logs-2026.03", "columns": [{ "name": "@timestamp", "type": "date" }, { "name": "land", "type": "keyword" }] }] }
```

CSV files answer `tables` with one table named like the file and the column types inferred from
the first 1,000 rows (`int64`, `number`, `time`, `bool`, `string`). JSON and NDJSON files and
HTTP JSON answer the sampled document schema of the first 1,000 documents (see
[The documents shape](#the-documents-shape)):

```json
{ "kind": "fields", "fields": [{ "path": "kunde.name", "coverage": 1.0, "types": [{ "name": "string", "share": 1.0 }] }] }
```
MongoDB lists the database's collections (up to 1,000, by name, without `system.*`). The first
100 also get their indexes (keys in index order) and the field paths of a random sample of up to
100 documents (`$sample`, 2 seconds each; `sampled` is 0 where the sample did not run or failed).
`fields` has the form of the result schema (see [The documents shape](#the-documents-shape)).

```json
{ "kind": "collections", "database": "shop", "collections": [{
  "name": "bestellungen", "type": "collection",
  "indexes": [{ "name": "ts_land", "keys": [{ "field": "ts", "kind": -1 }, { "field": "land", "kind": 1 }], "unique": true }],
  "fields": [{ "path": "land", "coverage": 1, "types": [{ "name": "string", "share": 1 }] }],
  "sampled": 100 }] }
```

`type` is `collection`, `view` (no indexes) or `timeseries`.

Graphite answers `metrics`: the metric names of `metrics/index.json` (graphite-web), else the
first two levels of the tree from `metrics/find`, at most 10,000, and in `labels` the tag names
where the server keeps tags. Oracle answers `tables` from `all_tab_columns` outside Oracle's own
schemas (the owner as `schema`, at most 20,000 columns); `clickhouse_native` answers as
`clickhouse`. Redis lists keys found with `SCAN` (never `KEYS`), at most 1,000 in pages of 500
and 50 pages, sorted by name, each with its type as `TYPE` answers it (`string`, `hash`, `list`,
`set`, `zset`, `stream`, `ReJSON-RL`, `TSDB-TYPE`); `complete` is true when the scan reached the
end of the database:

```json
{ "kind": "keys", "keys": [{ "name": "user:42", "type": "hash" }], "complete": true }
```

Graph kinds:

```json
{ "kind": "graph", "labels": ["Person"], "edgeTypes": ["KNOWS"], "propertyKeys": ["name", "since"], "queries": ["nachbarn"] }
```

Neo4j answers `db.labels()`, `db.relationshipTypes()` and `db.propertyKeys()`; Memgraph a sample
of up to 10,000 nodes and relationships; TigerGraph its vertex types, edge types and attribute
names, and in `queries` the installed queries (4.x) and the approved ones. `queries` is omitted
when empty. `queryParams` (TigerGraph 4.x, omitted when empty) holds the declared parameters of
the queries whose info is readable, by query name, in their order, each `{ "name", "type" }` with
the type as GSQL writes it (`INT`, `STRING`, `SET<INT>`, `VERTEX<Person>`, `VERTEX`):
`"queryParams": { "nachbarn": [{ "name": "p", "type": "VERTEX<Person>" }, { "name": "tiefe", "type": "INT" }] }`.

Errors: `502 datasource_error`, `422 datasource_target_blocked`, `504 query_timeout`.

## Graph schema: `GET /orgs/{orgId}/datasources/{datasourceId}/graph-schema`

Neo4j, Memgraph and TigerGraph: the schema as a graph, for the schema panel and for completion
that filters properties by label. Needs `datasources:query` on the source, as `schema` does.
`?refresh=true` reads the source again; otherwise the answer is kept with the source's
connection for five minutes (a change of the source's settings starts afresh).

```json
{
  "source": "procedures",
  "labels": [{ "name": "Person", "count": 3, "properties": [{ "name": "name", "types": ["string"], "mandatory": true }] }],
  "edgeTypes": [{ "name": "KENNT", "count": 2, "properties": [{ "name": "seit", "types": ["integer"] }] }],
  "links": [{ "from": "Person", "type": "KENNT", "to": "Person" }],
  "truncated": false,
  "readAt": 1800000000000
}
```

- `source` says how it was read and what the counts mean: `procedures` (Neo4j: `db.labels()`,
  `db.relationshipTypes()`, exact counts from the count store for up to 1,000 labels and types,
  properties from `db.schema.nodeTypeProperties()` and `db.schema.relTypeProperties()`, links from
  `db.schema.visualization()`, all read-only), `schemaInfo` (Memgraph started with
  `--schema-info-enabled`: `SHOW SCHEMA INFO`, exact counts, links with counts), `sample`
  (Memgraph without it: the first `sampleSize` (10,000) nodes and relationships; counts are
  within the sample) and `catalog` (TigerGraph: vertex and edge types with their attributes from
  the schema, no counts; an edge type's links from its edge pairs, `""` for any type).
- A node with several labels counts for each; an end without a label is the label `""`.
- `types` are `string`, `integer`, `float`, `boolean`, `date`, `dateTime`, `localDateTime`,
  `time`, `localTime`, `duration`, `point`, `list`, `map`, `bytes`, `enum`, or another type in
  lower case as the source names it. `mandatory` is omitted where the source does not say.
- At most 2,000 labels, edge types and links each; `truncated` is true when there were more.

Labels, edge types and links come largest first, so the cut leaves out the smallest; without
counts by name.

Other kinds answer `422 query_rejected` with `graph.schema_unsupported`. Errors as for `schema`.

### Counting on request: `POST /orgs/{orgId}/datasources/{datasourceId}/graph-schema/count`

"Zählen" for a label or edge type without a count (TigerGraph, a Memgraph sample): `{ "label":
"Kunde" }` or `{ "edgeType": "KAUFT" }` answers `{ "count": 18240 }`, counted with a counting
pattern (`count: true`) run as any query, with its limits and timeout. Needs `datasources:query`;
other kinds `pattern.unsupported_source`.

## Query plans: `POST /orgs/{orgId}/datasources/{datasourceId}/plan`

`EXPLAIN` or `PROFILE` of a query as a plan tree. Needs `datasources:query` on the source: a
plan is a free query, and `PROFILE` runs it.

```json
{ "query": { "cypher": "MATCH (a:Person)-[:KENNT]->(b) WHERE a.name = $n RETURN b" }, "mode": "profile", "variables": { "n": "Ana" } }
```

`query` is the source's own form (`{"cypher"}` or `{"pattern"}`, see "Graph patterns");
`timeRange` (optional, for the time macros) defaults to the last hour. The query goes through
the same read-only check as running it (a leading `EXPLAIN` or `PROFILE` in the text is replaced
by `mode`), runs in a read transaction with the source's time limit, and with `PROFILE` its
records are counted and dropped, never sent. Memgraph refusing a plan inside a transaction
("not allowed in multicommand transactions", and only that) runs it outside one, still as a read
(`mode: "r"`) with the same server-side timeout (`tx_timeout`); there the query check and the
user's privileges keep it read-only as for every Memgraph query. A plan counts as a query of the
source in its usage (docs/api/usage.md), as a free query does.

```json
{
  "mode": "profile", "available": true, "query": "MATCH (a:Person)-[:KENNT]->(b) WHERE a.name = $n RETURN b",
  "totalDbHits": 11,
  "root": { "operator": "ProduceResults", "details": "b", "identifiers": ["a", "b"], "estimatedRows": 1,
            "rows": 1, "dbHits": 0, "timeMs": 0.025,
            "children": [{ "operator": "Expand(All)", "details": "(a)-[anon_0:KENNT]->(b)", "rows": 1, "dbHits": 4, "children": [] }] }
}
```

- Neo4j sends the plan in the metadata at the end of the result (`plan`, `profile`):
  `operator` without the `@neo4j` suffix, `details`, `identifiers`, `estimatedRows`, and with
  `PROFILE` `rows`, `dbHits` and `timeMs`. `totalDbHits` adds up `dbHits`.
- Memgraph answers rows, one per operator, drawn as a tree with `*` and `|`: `operator` and
  `details` (`ScanAllByLabel`, `(a :Person)`), and with `PROFILE` `rows` (its actual hits),
  `timeShare` (percent of the whole) and `timeMs`.
- TigerGraph: `available: false`, `reason: "plan.not_available_gsql"`: GSQL has no plan that
  TigerGraph gives for queries in general. Other kinds: `available: false`, `plan.unsupported`.
  A plan the database did not send: `available: false`, `plan.empty`.

Errors as for a query: `422 query_rejected` (the query check), `502 datasource_error`,
`504 query_timeout`.

## Graph patterns

A pattern is a query form of its own on Neo4j, Memgraph and TigerGraph, `{"pattern": {...}}`,
in free queries, dashboards and saved analyses alike: nodes with labels and property conditions,
edges with types, direction, path length and optional parts, and a limit. The source compiles it
into Cypher or GSQL (the result's `executedQuery` and the routes below show the text) and runs
that text through the same read-only check as a typed query.

```json
{
  "nodes": [
    { "id": "k", "labels": ["Kunde"], "ids": { "param": "nummern" } },
    { "id": "f", "labels": ["Firma"], "conditions": [{ "property": "name", "op": "eq", "value": { "param": "firma" } }] },
    { "id": "s", "labels": ["Ort"] }
  ],
  "edges": [
    { "id": "e", "from": "k", "to": "f", "types": ["KUNDE_VON"], "direction": "out" },
    { "id": "o", "from": "f", "to": "s", "types": ["SITZ_IN"], "optional": true, "minHops": 1, "maxHops": 1 }
  ],
  "limit": 500,
  "parameters": [
    { "name": "firma", "type": "string", "label": "Firma", "choices": { "label": "Firma", "property": "name" } },
    { "name": "nummern", "type": "idList" }
  ]
}
```

- Nodes: `id` (letters, digits and `_`, starting with a letter, at most 32 characters, not a
  keyword of Cypher or GSQL, not starting with `kz_`), `labels` (one of them; TigerGraph takes one
  vertex type), `conditions` with `matches` (`all`, the default, or `any`: one of them), and
  `ids`, the database's own ids (Neo4j element ids, Memgraph ids as whole numbers, TigerGraph
  primary ids of the node's vertex type), a list or an `idList` parameter.
- Edges: `id`, `from`, `to`, `types` (any of them; any type when empty), `direction` (`out`, `in`,
  `both`), `minHops` and `maxHops` (default 1; at most the server setting
  `datasources.pattern_max_hops`, default 6, ceiling 20; a longer path is `pattern.hops_invalid`
  with `max`), `optional` (Cypher only), and `conditions` with `matches` (only on a single edge,
  not a path).
- Conditions: `property`, `op` (`eq`, `ne`, `lt`, `le`, `gt`, `ge`, `contains`, `startsWith`,
  `endsWith`, `in`, `isNull`, `isNotNull`, `inRange`) and `value`, a literal `{ "value": ... }` (text, number,
  true or false, or for `in` a list of texts or numbers of one kind; lists of true and false are
  refused) or a parameter `{ "param": "name" }`. `inRange` ("Zeitraum des Dashboards") takes no
  value: the property lies within the run's time range, both ends included, written as
  `x.p >= $__timeFrom AND x.p <= $__timeTo` (Cypher's date and time with a time zone; the way back reads
  that pair as one condition). Names (labels, types, properties) have no
  control characters and no backslashes.
- `parameters`: the template parameters with their `type` (`string`, `integer`, `float`,
  `boolean`, `stringList`, `integerList`, `floatList`, `idList`), an optional `label`, and
  optional `choices` ("Auswahl aus Werten": the values of `property` on nodes of `label`, see
  "Search templates"). A parameter may not have the name of a node or edge. Values come from the
  request's variables and are converted to the type (text holding a number becomes the number;
  text for a list is pasted values: split at line breaks, commas, semicolons and tabs, for
  `idList` also at spaces; empty entries and repeats are left out and reported). A list holds at
  most `datasources.pattern_max_values` values (server setting, default 10,000; ceiling 100,000;
  `pattern.too_many_values` with `max`). List parameters of a pattern are exempt from the
  variables' 1,000 values and 64 KiB; together they may take 4 MiB. The exemption is the
  pattern's only: a query of another kind in the same request (or panel) that names such a long
  list (`$ids`) is refused with `variables.list_too_long`, and so is any TigerGraph `gsql` or
  `installed` query next to it, since TigerGraph takes its parameters from the variables by name.
- `count: true` counts the matches instead of returning them ("Treffer zählen"): a frame with one
  field `matches`.
- Limits: 20 nodes, 30 edges, 20 conditions per node or edge, 20 parameters, `limit` at least 1
  (default 500); the data source's row limit caps it. The required part must hang together (no
  cross product); each optional edge touches the rest of the pattern.

Notices on a pattern's result (`info`): `pattern.limit_reached` (`limit`) when the matches reached
the limit; whether there are more is not counted ("nicht gezählt"; a second query with `count:
true` counts them). For each list used as `ids` or with `in`: `pattern.values_found` (`name`,
`found`, `total`, and for pasted text `duplicates`, `empty`), how many of its values the result
holds ("9 von 12 gefunden"); a literal list is named `list`.

Values never become text in the query: every literal is a parameter of its own (`$kz_v0`), every
template parameter the parameter of its name, both typed; labels, types and property names are
quoted in backticks in Cypher, and GSQL takes plain names only (`pattern.gsql_name`). A variable
never reaches a pattern's query as a name.

The compiled Cypher (each edge a path of its own, optional edges in `OPTIONAL MATCH` with the
conditions of what they bring in):

```text
MATCH kz_p0 = (k:Kunde)-[e:KUNDE_VON]->(f:Firma)
WHERE elementId(k) IN $nummern AND f.name = $firma
OPTIONAL MATCH kz_p1 = (f)-[o:SITZ_IN]->(s:Ort)
RETURN kz_p0, kz_p1
LIMIT 500
```

Several labels are written as a condition, `(k:Kunde OR k:Interessent)`; "any" conditions as one
group joined by `OR`. A count ends with `RETURN count(*) AS matches` and no limit. Memgraph writes
`id(k) IN $nummern`. GSQL (syntax v2) is an interpreted query whose header declares every value
with its type (`SET<VERTEX<Kunde>>` for ids, which seed the node). GSQL runs `ACCUM` over every
match before `LIMIT`, and its `LIMIT` counts output vertices, not matches; so a first `SELECT`
limits the start nodes (`kz_m ... LIMIT n`), and a second keeps at most `n` matches as tuples in a
`HeapAccum` of size `n`, whose nodes and single edges are then collected. As in Cypher, `limit` is
the most matches the answer holds; the query prints how many it kept (`kz_found`, taken out of
the answer), and a full heap gives `pattern.limit_reached`. The tuple type (`kz_match`) is declared
only where the graph's installed query names can be read and none is called so, since the read-only
check allows a `TYPEDEF` only then; otherwise (TigerGraph 3.x) the limit bounds the start nodes,
the matches starting there are collected, and there is no `pattern.limit_reached`. A count adds
one per match. TigerGraph refuses with a
reason what GSQL cannot say: optional edges (`pattern.gsql_optional`), more than one type per
node (`pattern.gsql_one_type`), ids without a vertex type (`pattern.gsql_ids_type`), and the
operators `contains`, `startsWith`, `endsWith`, `isNull`, `isNotNull` and `inRange`
(`pattern.gsql_operator`). In GSQL a path of more than one edge has no edge alias, so its edges
are not in the result, only its nodes.

### Compile: `POST /orgs/{orgId}/datasources/{datasourceId}/patterns/compile`

`{ "pattern": {...}, "variables": { "firma": "Acme" } }` answers the text the pattern runs as on
this source and the values of its parameters: `{ "text": "MATCH ...", "parameters": { "firma":
"Acme", "kz_v0": 18 }, "limit": 500, "lists": [{ "name": "ids", "values": 12, "duplicates": 1,
"empty": 1 }] }` (`limit` after the source's cap, none for a count; `lists` for pasted lists: "12
Werte erkannt, 1 doppelt entfernt, 1 leere Zeile übergangen"). A template parameter without a
value compiles all the same and is left out of `parameters`. Needs `datasources:query` on the source. A pattern that is not valid is
`422 validation` with `field: pattern` and its reason; other kinds `pattern.unsupported_source`.

### The way back: `POST /orgs/{orgId}/datasources/{datasourceId}/patterns/parse`

`{ "text": "MATCH ...", "parameters": {...} }` reads Cypher (Neo4j, Memgraph) or GSQL
(TigerGraph) into a pattern: `{ "representable": true, "pattern": {...} }`. Anything outside the
subset below answers `{ "representable": false, "reason": "pattern.not_representable", "params":
{ "part": "OR" }, "message": "..." }` (or the `pattern.*` reason of a rule the pattern breaks),
never a pattern that leaves part of the query out. `parameters` are the values a compiled pattern
came with: a `kz_v...` parameter with a value there reads back as that literal. Other parameters
become template parameters, typed by where they stand (`string`; `stringList` after `IN`;
`idList` for ids). Needs `datasources:query`; text up to 100,000 bytes.

- Cypher: one or more `MATCH` clauses with comma-separated paths, each with an optional `WHERE`;
  then `OPTIONAL MATCH` clauses with exactly one relationship each and a `WHERE` that names only
  what that clause brings in; then `RETURN` with names only (or `*`, or `count(*)` for a count)
  and an optional `LIMIT` with a number (without it, the pattern's default limit). Nodes
  `(a:L {key: value})` or `(a:L1|L2)` (one of them; `(a:L1:L2)`, all of them, is not
  representable),
  relationships `-[r:A|B*1..3 {key: value}]->`, `<-[...]-`, `-[...]-` and the forms without
  brackets; a path needs a maximum length. Conditions joined by `AND`: `x.key` with `=`, `<>`,
  `<`, `<=`, `>`, `>=`, `CONTAINS`, `STARTS WITH`, `ENDS WITH`, `IN`, `IS NULL`, `IS NOT NULL`,
  and `elementId(x) IN ...` or `id(x) IN ...`; in parentheses, one element's conditions joined
  by `OR` ("any") or its label tests `(x:A OR x:B)`; values are literals or `$parameters`.
- GSQL: `INTERPRET QUERY (...) FOR GRAPH g [SYNTAX v2] { ... }` with parameters of the types
  above, optional `SetAccum<VERTEX>` and `SetAccum<EDGE>` declarations, seeds `X = {param};`,
  `X = {Type.*};` or `X = {ANY};`, exactly one `SELECT` with comma-separated paths (`Type:a
  -((T>|U>):e)- Type:b`, the bare `-(T>|U>:e)-` still read, `<T` and `T` for the other
  directions, `(T>)*1..3` for a path; a parenthesised group may stand without a length), `WHERE`
  with conditions joined by `AND` (`==`, `!=`, `<`, `<=`, `>`, `>=`, `IN`) or one element's in
  parentheses joined by `OR`, `ACCUM` only adding aliases to those accumulators, and `LIMIT` with
  a number; or the compiled pair, a limited `SELECT` and an equal one from its result; then
  `X = {@@acc};` and `PRINT`.
- Everything else (`OR` across elements, `NOT`, `WITH`, functions, other aggregations,
  `ORDER BY`, other `SELECT`s, other statements) is not representable.

### Search templates

A saved analysis (docs/api/analyses.md) with `parameters` in its model, or with pattern targets
that declare parameters, is a search template, such as "Kunden von $firma". Whoever may read the
analysis (`analyses:read`, viewers included) runs it through `POST
/orgs/{orgId}/analyses/{analysisId}/query` with `variables` for those parameters, and only those:
an unknown variable is `422` (`variables.unknown`). It runs the stored queries, never a free
query, so a viewer needs no `datasources:query`. Values are converted to the declared type
(`pattern.parameter_type`, `422` with `field: variables`), bound as parameters (also in a
template's Cypher or GSQL text, where `$firma` is a parameter), and a pattern target without a
value answers `pattern.parameter_missing` for its `refId`. Each value takes the declared type and
then reaches the query as that language takes variables: bound in SQL, Cypher, GSQL and patterns,
escaped text where the language has no parameters (PromQL, LogQL; "Variables").

A parameter with `choices` (`{ "label", "property", "refId"? }`) offers the values of one
property ("Auswahl aus Werten"). They come from the data source of the pattern target that
declares the parameter, else of the target `refId` names; a template that names neither is
refused when saved (`model.parameters[i].choices.refId`). `POST
/orgs/{orgId}/analyses/{analysisId}/parameters/{name}/choices` with `{ "search": "nord" }`
(optional, at most 200 characters, without regard to case) answers `{ "values": [...], "more":
false }`, at most 200 values in order, `more` when there are more. It runs a fixed query of the
template on that source: in Cypher `MATCH (n:L) WITH n.p AS value WHERE value IS NOT NULL AND
NOT valueType(value) STARTS WITH 'LIST' AND NOT valueType(value) STARTS WITH 'MAP' WITH value
WHERE toLower(toString(value)) CONTAINS toLower($kz_search) RETURN DISTINCT value ... LIMIT 201`
with the search bound (lists and maps are no choices). `valueType` needs Neo4j 5.13 or later (or
Memgraph); a server that answers it has no such function gets the same query without the list
and map filter, where a list value is the source's error. In GSQL the values of at most 10,000
nodes whose property is `LIKE` the search (bound as `kz_search`, with `\`, `%`, `_`, `[` and `]`
escaped by `\` so they match themselves), searched, sorted and cut again by Kalzit. Reading the analysis authorizes it, as it authorizes
the template's stored queries; readers see the values of that one property only. A parameter
without `choices` is `404`.

## Queries: `POST /orgs/{orgId}/query`

Body `QueryRequest`, answer `QueryResponse` (types generated in `ui/src/api/generated/shapes.ts`):

```json
{
  "queries": [{ "refId": "A", "datasourceId": "0199…", "query": { "sql": "SELECT ..." } }],
  "timeRange": { "from": 1799990000000, "to": 1800000000000 },
  "intervalMs": 30000,
  "maxDataPoints": 1000,
  "variables": { "land": "Österreich", "ids": [1, 2] }
}
```

Explore also sends `"explore": true` (optional, default false): the successful queries of the run are
then kept in the caller's private Explore history (`docs/api/explore-history.md`).

`"refresh": true` (optional) runs every query in its source even when the
[query cache](#query-cache) holds its answer, and keeps the new answer; `Cache-Control: no-cache`
does the same.

- 1 to 50 queries, each with its own `refId` (1 to 64 characters); `timeRange.from` not after
  `timeRange.to`, both within the years 1 to 9999. Otherwise `422 validation` (`field`: `queries`
  or `timeRange`).
- `intervalMs` is optional; without it the interval is the range divided by `maxDataPoints`
  (default 1000), rounded up to a familiar step (1 ms ... 1 week).
- `limit` on a query lowers the row limit for it.
- The answer is `200` with one entry per `refId`, either `{"result": QueryResult}` or
  `{"error": {"code", "message", "reason", "params"}}`; one failing query does not fail the
  others. `not_found` and `forbidden` carry no `reason`: the code says it all.
- A result also carries `elapsedMs`: how long that query took on the server, from its start to
  its answer (a cache hit included). The panel editor shows it next to the query's row count.
  Results pushed by live updates leave it out.

Per-query error codes: `not_found` (no such data source in this organization), `forbidden`,
`query_rejected` (not a single read-only `SELECT`/`WITH`, a forbidden function, a writing stage,
a variable without a value, wrong query form), `datasource_target_blocked`, `datasource_error`,
`query_timeout`.

Queries run in parallel, at most 8 at a time per user and 64 on the whole server (more wait,
within their timeout); "Test connection" and schema reads count against the same limits. Results
of all running requests together are held to 1 GiB. Queries are cancelled when the client goes away
(SQL Server receives a cancel; PostgreSQL and MySQL/MariaDB also stop by their server-side time
limit). SQL and Prometheus results are frames, MongoDB results are documents (see
[MongoDB](#mongodb-a-pipeline-or-find)). Frames:

- Field types: `time` (Unix ms), `number`, `int64` (decimal strings, e.g. `COUNT(*)` and `BIGINT`),
  `decimal` (exact decimal strings with the column's scale, such as `"12.50"`: `NUMERIC`/`DECIMAL`
  in PostgreSQL, MySQL/MariaDB and SQL Server, PostgreSQL's `MONEY` with the fraction digits of
  the server's `lc_monetary`, asked per query),
  `date` (a day without time or zone, `DATE`, as the Unix ms of its midnight UTC; the UI shows it
  as that day in every zone and draws it at that day's midnight on the viewer's clock), `string`,
  `bool`, `json`; missing values are `null`. A decimal that is not a number (PostgreSQL's `NaN`,
  infinities) is `null`. Exact means: tables, stats showing the last, smallest or largest value,
  CSV and JSON exports and Excel cells (up to 15 significant digits; longer decimals are text
  cells) keep every digit. Sums, means and other calculations, charts and calculated fields work
  with the nearest floating point number. The UI leaves out the zeros at the end of a decimal
  with more than six fraction digits.
- SQLite types a column by its declared type, by SQLite's affinity rules: `INTEGER` (and every
  type containing `INT`) is `int64`; `REAL`, `FLOAT`, `DOUBLE` are `number`; `TEXT`, `CHAR`,
  `VARCHAR`, `CLOB` are `string`; `BOOLEAN` is `bool`; `DATE`, `TIME`, `DATETIME`, `TIMESTAMP` are
  `time`. So a table without rows still answers its types. Columns without a declared type
  (expressions such as `r * 2`), with `NUMERIC`/`DECIMAL` (which hold integers and reals alike) or
  with an unknown type take the type of their first value; without any value they are `string`.
  Such a column that started with whole numbers becomes `number` at its first value with a
  fraction (the values before it are converted), so later decimals are never lost; whole numbers
  beyond 2^53 in it are rounded to the nearest number, which one `frame.value_rounded` notice
  per column counts (`count`).
  A value is converted to the column's type where nothing is lost: an integer in a `number`
  column, a whole-number REAL in an `int64` column (its integer). Any other value that does not
  fit, such as `2.5` in an `int64` column, is `null`; one `frame.value_mismatch` notice per
  column says how many (`count`, counting only rows in the answer, not one the row limit cut).
- Numbers in a SQLite `time` column are Unix time: a value whose magnitude is above 10^11 is
  milliseconds, any other value seconds (what `unixepoch()` returns; fractions are kept to the
  millisecond). 10^11 seconds lie in the year 5138 and 10^11 milliseconds in 1973, so both
  readings cover the dates people store. Text is read in the forms SQLite's date functions write.
  A time outside the years 1 to 9999 (for example a huge number) is `null` and counts as a
  mismatch.
- SQLite reads the file's current schema on every query, so a table recreated with other column
  types answers with its new types at once.
- `meta.executedQuery` is the statement as sent, with placeholders instead of values.
- Hitting the row limit (`datasources.max_rows`, the source's `maxRows`, the query's `limit`) or the
  response memory limit (`datasources.max_response_bytes`, default 128 MiB, shared by all queries
  of the request and counted as the results hold them in memory: 32 bytes per value plus string
  text and document entries) cuts the frame: `meta.rowsTruncated` is true and `meta.notices` says why. Columns of types the
  server cannot show are `null` with a notice.
- A notice is `{ "severity": "info" | "warning", "code", "params", "text" }`: `code` is a reason
  from [Reasons](#reasons) (`frame.*`, `prometheus.warning`), `text` the English fallback.

### SQL kinds: `{"sql": "..."}`

Exactly one `SELECT` or `WITH` statement. Rejected: other statements, several statements,
`SELECT ... INTO`, `FOR UPDATE`/`FOR SHARE` and other locking clauses, data-modifying `WITH`,
MySQL executable comments (`/*! ... */`), and file, network and session functions (`LOAD_FILE`,
`pg_read_file`, the `pg_ls_` directory listings, `lo_import`, `dblink`, `query_to_xml`, `OPENROWSET`,
`OPENDATASOURCE`, `sys.dm_os_enumerate_filesystem`, `sys.dm_os_file_exists`,
`OPENQUERY`, `load_extension`, named locks, `NEXT VALUE FOR`, functions with server-side effects
such as WAL switches, statistics resets, replication slots, backups, advisory locks and
sequences, ...), also when used as a table in `FROM`. PostgreSQL Unicode-escaped names and strings
(`U&"..."`, `U&'...'`) are refused. SQL Server table hints other than `NOLOCK` and
`READUNCOMMITTED` (on tables, joins and CTE references, also in the old `t (HINT)` form) and query
hints (`OPTION (...)`) are refused. MySQL/MariaDB: `--` starts a comment only before a space or control character, as on the
server. PostgreSQL and MySQL/MariaDB run in a read-only transaction; SQLite opens the file
read-only; every transaction is rolled back. PostgreSQL queries run with
`standard_conforming_strings = on`; MySQL/MariaDB sessions run with `sql_mode =
NO_ENGINE_SUBSTITUTION` (no `ANSI_QUOTES`, no `NO_BACKSLASH_ESCAPES`), so the server reads the text
as the check did. A MySQL/MariaDB server that supports neither `max_execution_time` nor
`max_statement_time` is refused, since its queries could not be stopped.

Macros and variables become bind parameters; the only variable text in the SQL is a quoted
identifier, and only from the source's schema:

| Write | Becomes |
|---|---|
| `$__timeFilter(col)` | `(col BETWEEN <from> AND <to>)`; SQLite compares times, not text: Unix seconds or milliseconds (as numbers, the rule above) against the range in ms, text through `julianday`, so ISO times with `T` or a space, with or without a zone, match exactly at the edges. Plain ranges in front of that test (seconds, milliseconds, text from the day before to the day after) let SQLite use an index on the column |
| `$__timeFrom`, `$__timeTo` | the range's ends as timestamps (SQLite: text `YYYY-MM-DD HH:MM:SS.SSS`, UTC) |
| `$__interval` | the interval (PostgreSQL: an `interval`; others: text such as `30s`) |
| `$__interval_ms` | the interval in milliseconds (integer) |
| `$__time(col)` | `col AS "time"` (the alias quoted as the engine quotes names) |
| `$__timeEpoch(col)` | the column as Unix seconds, `AS "time"` |
| `$__timeGroup(col, interval[, fill])` | the start of the `interval`-long bucket that holds the column's time, counted from 1970-01-01 UTC, in the engine's time type (SQLite: text `YYYY-MM-DD HH:MM:SS`); see the table below |
| `$__timeGroupAlias(col, interval[, fill])` | the same, `AS "time"` |
| `$__unixEpochFilter(col)` | `(col >= <from> AND col <= <to>)` for a column of Unix seconds (bound integers) |
| `$__unixEpochNanoFilter(col)` | the same for Unix nanoseconds |
| `$__unixEpochFrom`, `$__unixEpochTo` | the range's ends as Unix seconds (integers) |
| `$__unixEpochNanoFrom`, `$__unixEpochNanoTo` | the range's ends as Unix nanoseconds (integers) |
| `$__unixEpochGroup(col, interval)` | the start of the bucket of a Unix seconds column, as Unix seconds |
| `$__unixEpochGroupAlias(col, interval)` | the same, `AS "time"` |
| `$name`, `${name}` | the variable's value; a list becomes `?, ?, ?` (use in `IN (...)`), an empty list `NULL` |
| `${name:identifier}` | a quoted identifier; the value must be a table or column name from the source's schema |

Macros without arguments may be written with or without `()`. The column argument of a macro is a
column name, not an expression: `ts`, `t.ts`, or a name in the engine's own quotes (`"a b"` in
PostgreSQL, SQL Server, ClickHouse, Oracle, Snowflake and InfluxDB; `` `a b` `` in MySQL,
ClickHouse, BigQuery and Databricks; `[a b]` in SQL Server; all three in SQLite), without a
backslash; `$__timeFilter(col)` takes the same. `interval` is a
duration written as a number and a unit (`ms`, `s`, `m`, `h`, `d`, `w`, `y`; a bare number is
seconds), optionally in single quotes (`1h`, `'5m'`, `90`), or `$__interval`, or a variable
(`$bucket`, `${bucket}`) whose value is such a duration or `auto` (the request's interval), as an
interval variable holds. The interval is checked and written into the SQL as a whole number of
seconds (at least 1, at most ten years), never as text from the query or the variable; any other
value is refused (`sql.macro_interval`, `sql.macro_interval_variable`). Writing the same group in
`SELECT` and `GROUP BY` gives the same text, so the two match.

`fill` adds a row for every bucket of the time range that has none, after the query ran: `NULL`
(empty values), `previous` (the values of the row before) or a number (in number columns, empty
elsewhere). The time column is the one named `time` (as the alias macros name it), else the first
time column; the rows must have one rising time each (`ORDER BY 1`, one row per bucket), and the
buckets of the range and the filled result must stay within the row limit and the response size
limit, otherwise nothing is added and a notice says why (`frame.fill_order`,
`frame.fill_row_limit`, `frame.fill_no_time`, `frame.size_limit`); the bucket count is checked
before any row is made. SQLite has no time type, so its `$__timeGroup` is text and `fill` answers
`frame.fill_no_time` there.

Buckets round down, also for times before 1970. Oracle reads a time column through `CAST(col AS
DATE)`, so a `TIMESTAMP WITH TIME ZONE` column is grouped by its own local time, not by UTC.

How each engine writes the time macros (`S` is the interval in seconds):

| Engine | `$__timeEpoch(col)` | `$__timeGroup(col, S)` | `$__unixEpochGroup(col, S)` |
|---|---|---|---|
| PostgreSQL | `extract(epoch from col)` | `to_timestamp(floor(extract(epoch from col) / S) * S)` | `FLOOR(col / S) * S` |
| MySQL, MariaDB | `UNIX_TIMESTAMP(col)` | `FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(col) / S) * S)` | `FLOOR(col / S) * S` |
| SQL Server | `DATEDIFF_BIG(second, '1970-01-01', col)` | `DATEADD` of the bucket's days and seconds (`FLOOR` of the seconds since 1970 by `S`) to `1970-01-01` (`datetime2`) | `FLOOR(col / S) * S` |
| SQLite | numbers by the seconds/milliseconds rule, text through `strftime('%s', col)` | `datetime(<epoch> - ((<epoch> % S) + S) % S, 'unixepoch')` | `c - ((c % S) + S) % S` with `c = CAST(col AS INTEGER)` |
| ClickHouse | `toUnixTimestamp(col)` | `toDateTime(intDiv(toUnixTimestamp(col), S) * S, 'UTC')` | `intDiv(col, S) * S` |
| Oracle | `ROUND((CAST(col AS DATE) - DATE '1970-01-01') * 86400)` | `CAST(DATE '1970-01-01' + FLOOR(<epoch> / S) * S / 86400 AS TIMESTAMP)` | `FLOOR(col / S) * S` |
| BigQuery | `UNIX_SECONDS(col)` (a `TIMESTAMP` column) | `TIMESTAMP_SECONDS(CAST(FLOOR(UNIX_SECONDS(col) / S) * S AS INT64))` | `CAST(FLOOR(col / S) * S AS INT64)` |
| Snowflake | `DATE_PART(EPOCH_SECOND, col)` | `TIME_SLICE(col, S, 'SECOND')` | `FLOOR(col / S) * S` |
| Databricks | `unix_timestamp(col)` | `timestamp_seconds(floor(unix_timestamp(col) / S) * S)` | `FLOOR(col / S) * S` |
| InfluxDB 3 (SQL) | `extract(epoch from col)` | `date_bin(INTERVAL 'S seconds', col, TIMESTAMP '1970-01-01T00:00:00Z')` | `FLOOR(col / S) * S` |

Every SQL kind takes every macro of the table above.

String variables are bound as text. PostgreSQL reads each value as the type it expects at its
place: a text value where it expects another type (`$bucket::interval` with `1h`, `id = $id` on an
`integer` column) is sent as `CAST(CAST($1 AS text) AS <type>)`, a number where it expects
another number type likewise, so the database converts it as it would a written literal;
`meta.executedQuery` shows those casts. In the other engines compare text variables with
non-text columns through a cast. Hand-written placeholders (`$1`, `?`, `@P1`, `:name`) are rejected.
Times are compared in UTC (`TimeZone`/`time_zone` are set to UTC for the query).

### Prometheus: `{"expr": "...", "instant": false, "minStepMs": 15000}`

A range query by default (step: the interval, at least `minStepMs`, and at most 11,000 points per
series), an instant query at `timeRange.to` with `"instant": true`. The frame has a `time` field and
one `number` field per series, named like `up{job="api"}` with the series' `labels`. Warnings from
the server become notices.

Macros: `$__interval`, `$__interval_ms`, `$__rate_interval` (four intervals, at least `1m`); the
interval is the step actually asked for (the panel's interval raised to `minStepMs` and to the point
limit), so `[$__interval]` covers one step;
`$__range`, `$__range_s`, `$__range_ms`, `$__auto` (the interval), `$__timeFrom`, `$__timeTo`
(Unix seconds). Variables are allowed inside quoted strings (`job="$job"`), escaped for the
string; a list becomes `a|b` with regex characters escaped (use with `=~`). Outside a string a
variable is allowed only where its single value fits and only when the server checked that value:
a constant, or an interval or custom variable whose value is one of its own options; a
duration (`5m`, `1h30m`) in a range `[...]` or after `offset`, a plain number elsewhere outside
braces (`topk($n, ...)`). Every other variable outside a string is `query_rejected`
(`promql.variable_outside_string`). The same holds for LogQL.

#### Prometheus helpers

For query variables a Prometheus query may instead be a helper, answered as a one-column table
(`string`) from the read-only label and query endpoints:

| Query | Asks | Column |
|---|---|---|
| `{"helper": "labelValues", "label": "job", "metric"?: "up", "filter"?: "env=\"$env\""}` | `GET api/v1/label/<label>/values` with `match[]` | `value` |
| `{"helper": "labelNames", "metric"?: "up", "filter"?: "..."}` | `GET api/v1/labels` with `match[]` | `label` |
| `{"helper": "metrics", "regex"?: "node_.*"}` | `GET api/v1/label/__name__/values` with `match[]={__name__=~"<regex>"}` | `metric` |
| `{"helper": "queryResult", "expr": "topk(5, up)"}` | `GET api/v1/query` at `timeRange.to` | `result` |

The label endpoints are asked for the dashboard's range (`start`, `end`). `match[]` is the
selector `metric{filter}` (just `metric` without a filter), left out when neither is given. `label`
must be a label name (`prometheus.helper_label`), `metric` a metric name
(`prometheus.helper_metric`); `filter` is a list of label matchers and may hold no brackets,
braces, parentheses, `#` or `or` outside its strings (`prometheus.helper_filter`). Variables and macros
work as in `expr`, only inside quoted strings; the regex of `metrics` is escaped into its string,
so variables in it match literally. Ad hoc filters narrow every helper: they join the selector
(`{key="value"}` alone when there is none) or every selector of `expr`. `queryResult` answers one
line per series and sample, as `name{labels} value timestamp-ms` (scalars `value timestamp-ms`).
`executedQuery` shows the helper in the notation of other tools, with variables filled in:
`label_values(up{env="prod"}, job)`, `label_names(up)`, `metrics(node_.*)` (the regex as sent),
`query_result(topk(5, up))`. Any other field is `query.invalid_form`.

### ClickHouse: `{"sql": "..."}`

As the SQL kinds above, with ClickHouse's own syntax (`FINAL`, `PREWHERE`, `ARRAY JOIN`, lambda
functions). Kalzit sends each query over the HTTP interface by POST with `max_execution_time`
(the query time limit), `cancel_http_readonly_queries_on_client_close=1` and then `readonly=1`, so
the server stops the query at the limit or when Kalzit hangs up and refuses writes, DDL and
further setting changes; Kalzit adds `FORMAT JSONCompactEachRowWithNamesAndTypes` itself; it reads the answer row by row and stops at the row and size limits. Macros and variables
become query parameters: `{p1:Int64}` and `param_p1=...` (times as
`fromUnixTimestamp64Milli({p1:Int64}, 'UTC')`, `$__interval` as `toIntervalSecond` or, below whole
seconds, `toIntervalMillisecond`). Refused besides what all SQL kinds refuse: `SETTINGS` and
`FORMAT` clauses, query parameters written by hand (`{name:Type}`, `sql.placeholder`), `#`
outside strings (use `--` for comments), backslashes inside quoted names, `$` directly after a
name and here-doc strings (any `$` outside single-quoted strings and comments other than `$name`,
`${name}` and `$__` macros), and table functions that read files or reach other servers (`file`, `url`,
`s3`, `remote`, `mysql`, `postgresql`, `jdbc`, `executable`, `input`, ...). Types: `Int8` to
`UInt32` and floats `number`, 64-bit and larger integers `int64`, `Decimal` `decimal`, `Bool`
`bool`, `Date` and `Date32` `date`, `DateTime` and `DateTime64` `time` (in the column's zone, else
the server's from `X-ClickHouse-Timezone`), arrays, maps, tuples and JSON `json`, everything else
`string` (with a `frame.type_unsupported` notice for unknown types). The statement the checker
reads is built next to the one sent, from the same pieces, and both must tokenize alike apart from
the parameters (`sql.check_mismatch`), so text in comments, strings or quoted names can never
change what is checked. A user whose profile is already `readonly = 1` must allow
`max_execution_time` and `cancel_http_readonly_queries_on_client_close` to be set (a settings
constraint `changeable_in_readonly`), or use `readonly = 2`.

### ClickHouse, native protocol (`clickhouse_native`): `{"sql": "..."}`

As ClickHouse over HTTP: the same statement check, refusals, types and parameters. Kalzit opens
the TCP connection (port 9000, or 9440 with `tls`) to the checked address itself and speaks
ClickHouse's native protocol, without compression. Every query carries the settings
`max_execution_time` (the query time limit) and then `readonly=1`, and its parameters in the
protocol's own parameter field (`{p1:Int64}`; older servers without parameters over the native
protocol refuse the query, use the HTTP kind for them). A query that runs past its time limit, or stops at the row or size
limit, is cancelled on the server. On connecting, the protocol client sets
`date_time_input_format`, so a user whose profile is `readonly = 1` cannot connect; use
`readonly = 2` or a user with only `SELECT` grants. `DateTime64` values are cut to milliseconds;
`Time` becomes text such as `01:02:05`.

### Oracle: `{"sql": "..."}`

As the SQL kinds above, with Oracle's syntax (`FETCH FIRST n ROWS ONLY`, `ROWNUM`, `DUAL`,
`CONNECT BY`). Every query runs in a transaction opened with `SET TRANSACTION READ ONLY` and
rolled back after, so Oracle refuses a change itself (ORA-01456, answered as
`query.write_refused`; Oracle Free closes the session without the error instead, answered as
`oracle.statement_failed`). Values are bound by position (`:1`); times are bound as UTC text read with
`TO_TIMESTAMP(:n, 'YYYY-MM-DD HH24:MI:SS.FF3')`, `$__interval` as seconds read with
`NUMTODSINTERVAL(:n, 'SECOND')`. Refused besides what all SQL kinds refuse: binds written by hand
(`:name`, `sql.placeholder`), database links (`table@link`, `sql.database_link`), `q'...'` strings
(`sql.quote_delimited_string`), and the packages and functions that reach the network or files or
run SQL given as text, named anywhere in a dotted name (`UTL_HTTP`, `UTL_TCP`, `UTL_SMTP`,
`UTL_FILE`, `UTL_INADDR`, `DBMS_LDAP`, `DBMS_XMLGEN`, `DBMS_SQL`, `DBMS_JAVA`, `DBMS_SCHEDULER`,
`DBMS_PIPE`, `DBMS_LOCK`, `HTTPURITYPE`, `BFILENAME`, ...). `$` and `#` inside names
(`v$version`) are part of the name. Types: `NUMBER(p)` with up to 15 digits and `BINARY_FLOAT`,
`BINARY_DOUBLE` `number`, other `NUMBER`s `decimal`, `DATE` and `TIMESTAMP` `time` (read as UTC;
with a zone, converted to UTC), `BOOLEAN` `bool`, `JSON` `json`, everything else `string`; CLOB
values sent inline are text, larger ones empty with an `oracle.lob_skipped` notice. The driver is
pure Rust: no Oracle Client is installed or loaded. It speaks TNS directly and does not follow a
listener's redirect (`oracle.redirect_refused`) or support Oracle native network encryption
(`oracle.encryption_required`); use TLS (TCPS) for an encrypted connection, which is recommended:
over plain TCP the login exchange can be downgraded to the older 11g verifier. With TLS the
certificate is checked against `host`, trusting `caCert` when set, else the public roots built
into the driver (not the platform's store). The read-only transaction does not stop a function the
login may execute that writes in an autonomous transaction, so the login's grants are the boundary:
`CREATE SESSION`, `SELECT` on what it should read, and no `EXECUTE` beyond what the queries need.
`NEXTVAL` and `CURRVAL` are refused (`sql.sequence`). A query given up at its time limit is ended by
closing its session (the driver cannot send Oracle's break); a `CPU_PER_CALL` profile limit on the
login bounds a statement on the server.

### Graphite: `{"target": "..."}`

One render target as Graphite writes it, functions included (`sumSeries(app.*.requests)`),
passed through. Kalzit calls `GET render?target=...&from=...&until=...&format=json&maxDataPoints=...`
with the time range in Unix seconds, and only the read endpoints `render`, `metrics/find`,
`metrics/index.json`, `tags` and `version`. The frame has a `time` field and one `number` field per
series, named by Graphite's target and with the tags of tagged series as `labels` (without
`name`); the row limit counts points. Macros: `$__interval` (Graphite seconds such as `60s`),
`$__interval_ms`, `$__range`, `$__timeFrom` and `$__timeTo` (Unix seconds). Graphite has no
parameters, so variables go into the text: outside quotes only as a part of a path, holding letters,
digits and `_ - : . # @` (a list becomes `{a,b}`; checked dashboard variables may also hold `*` and
`?`), else `graphite.variable_characters`; inside a quoted string a value may hold no quote or
backslash (`graphite.variable_quote`), as Graphite servers disagree on escapes (carbonapi reads
none).

### Redis: `{"command": "..."}`

One command as `redis-cli` takes it: words separated by spaces, `"..."` with escapes (`\"`,
`\\`, `\n`, `\xHH`, ...), `'...'` with only `\'`. Every argument is sent as its own RESP bulk
string, so a value can never become a second command. Only commands that read and answer at once
run (an allow-list in the server): strings (`GET`, `MGET`, `STRLEN`, `GETRANGE`), keys (`EXISTS`,
`TYPE`, `TTL`, `SCAN`, `DBSIZE`, `OBJECT ENCODING`, `MEMORY USAGE`), hashes (`HGET`, `HMGET`,
`HGETALL`, `HKEYS`, `HSCAN`, ...), lists (`LRANGE`, `LLEN`, `LINDEX`, `LPOS`), sets (`SMEMBERS`,
`SSCAN`, `SINTER`, ...), sorted sets (`ZRANGE`, `ZRANGEBYSCORE`, `ZREVRANGE`, `ZSCORE`, `ZSCAN`,
...), `PFCOUNT`, geo reads (`GEOPOS`, `GEODIST`, `GEOSEARCH`, `GEORADIUS_RO`), `SORT_RO`, streams
(`XRANGE`, `XREVRANGE`, `XLEN`, `XINFO STREAM|GROUPS|CONSUMERS`), `INFO`, `TIME`, and with Redis
Stack or Redis 8 JSON (`JSON.GET`, `JSON.MGET`, `JSON.TYPE`, ...), search (`FT.SEARCH`,
`FT.AGGREGATE` without `WITHCURSOR`, `FT.INFO`, `FT._LIST`, `FT.TAGVALS`) and time series
(`TS.RANGE`, `TS.REVRANGE`, `TS.MRANGE`, `TS.MREVRANGE`, `TS.GET`, `TS.MGET`, `TS.INFO`,
`TS.QUERYINDEX`). Everything else is `redis.command_not_allowed`: writes, administration, scripts
(also `EVAL_RO` and `FCALL_RO`), transactions, blocking reads, `MONITOR` and `SUBSCRIBE`; `KEYS` is
`redis.keys_refused` (use `SCAN`).

Macros, in milliseconds as Redis keeps times: `$__timeFrom`, `$__timeTo`, `$__interval` and
`$__interval_ms`. A variable (`$name`, `${name}`) fills its place inside an argument; a word that
is only a variable with a list value becomes one argument per value (`MGET $keys`). The command's
name never comes from a variable (`redis.variable_in_command`); inside single quotes `$` is text.

The result follows from the command: a `value` column for one value or a list
(`GET`, `LRANGE`, `SMEMBERS`, ...; numbers when every value is one); `key`/`field`/`member` and
`value` for `MGET`, `HMGET`, `SMISMEMBER`, `ZMSCORE` and `GEOPOS`; `field` and `value` for
`HGETALL` and the info commands; `member` and `score` with `WITHSCORES`; `key` (or
`field`/`member` and their values) for the `SCAN` family, with a `redis.scan_more` notice naming
the next cursor; `section`, `key` and `value` for `INFO`; `time` and the key's values for
`TS.RANGE` and `TS.GET`; a `time` column and one column per series with its labels for
`TS.MRANGE`; `key`, `time` and `value` for `TS.MGET`. Documents: stream entries (`_id`, `_time`
from the id, then the fields), `JSON.GET` (a JSONPath answer `$...` gives one document per match;
`JSON.MGET` adds `_key`), `FT.SEARCH` hits (`_id`, `_score` with `WITHSCORES`, the fields, a JSON
index's `$` merged in; a `redis.search_total` notice) and `FT.AGGREGATE` rows. Binary values that
are not UTF-8 are empty with a `frame.binary_hidden` notice. The answer is read whole within the
response size limit (`redis.reply_too_large` beyond it).

### BigQuery, Snowflake and Databricks SQL: `{"sql": "..."}`

As the SQL kinds above, each with its own dialect (GoogleSQL, Snowflake SQL, Databricks SQL).
The three run a statement as a job in the warehouse; Kalzit waits for it, reads the result page
by page until the row limit, and cancels the job when it stops waiting (time limit, closed
request). Refused besides what all SQL kinds refuse: `$` outside `$name`, `${name}` and `$__`
macros (also `$$...$$` strings, Snowflake's `$1` and `SYSTEM$` functions), hand-written
placeholders (`?`; BigQuery `@name`), backslashes in quoted names (BigQuery, Databricks), raw
strings with a backslash (BigQuery, Databricks), `#` (Snowflake; a comment in BigQuery), stages
(`@name`, Snowflake), and functions that query other servers, read files, streams or secrets,
send HTTP requests or call models: BigQuery `EXTERNAL_QUERY` and the `ML.GENERATE_*` / `AI.*`
model functions; Snowflake `GET_PRESIGNED_URL`, `BUILD_SCOPED_FILE_URL`, `BUILD_STAGE_FILE_URL`,
`INFER_SCHEMA`, every function with a `$` in its name (also in double quotes, such as
`"SYSTEM$CANCEL_ALL_QUERIES"`), the Cortex functions (`SNOWFLAKE.CORTEX.*`) and every `AI_` function;
Databricks `read_files`, `read_kafka` and the other stream readers,
`http_request`, `secret`, `try_secret`, `list_secrets`, `remote_query`, `vector_search`,
`java_method`, `reflect`, every
`ai_` function and tables named by a file path (``parquet.`/data` ``, `sql.path_table`).

- BigQuery: the token asks for the `bigquery` scope (`jobs.insert`, which the dry run uses, and
  `jobs.cancel` do not accept `bigquery.readonly`), so the service account's roles (only BigQuery
  Data Viewer and Job User) are the boundary. Every query first runs as a
  dry run (`jobs.insert` with `dryRun`); unless BigQuery calls it a `SELECT` it is refused
  (`bigquery.not_select`), and when the estimated bytes exceed `maximumBytesBilled` too
  (`bigquery.bytes_limit`). The estimate comes with the result as the notice
  `bigquery.bytes_estimate`. The query then runs through `jobs.query` with GoogleSQL, positional
  parameters, `jobTimeoutMs` (the query time limit), `maximumBytesBilled`, the location and the
  default dataset. Macros: times are `TIMESTAMP_MILLIS(?)` with Unix milliseconds,
  `$__interval` is `INTERVAL ? MILLISECOND`. Types: `INT64` `int64`, `FLOAT64` `number`,
  `NUMERIC`/`BIGNUMERIC` `decimal`, `BOOL` `bool`, `TIMESTAMP` and `DATETIME` (as UTC) `time`,
  `DATE` `date`, `STRUCT`, `ARRAY` and `JSON` `json`, everything else `string`.
- Snowflake: one statement per request (`MULTI_STATEMENT_COUNT` 1) with `timeout` (the query
  time limit), `TIMEZONE` `UTC`, `QUERY_TAG` `kalzit`, `ROWS_PER_RESULTSET` (the row limit plus
  one), and the source's warehouse, role, database and schema. Positional bindings; times are
  `TO_TIMESTAMP_TZ(?, 3)` with Unix milliseconds, `$__interval` is text such as `30 seconds`.
  Types: `NUMBER` without scale `int64`, with scale `decimal`, `FLOAT` `number`, `BOOLEAN`
  `bool`, `DATE` `date`, `TIMESTAMP_*` `time`, `TIME` text (`12:30:00`), `VARIANT`, `OBJECT`
  and `ARRAY` `json`, everything else `string`. Result parts after the first are read as
  Snowflake sends them (gzip).
- Databricks: the Statement Execution API with `disposition: INLINE`, `format: JSON_ARRAY`,
  `row_limit` (the row limit plus one) and the source's warehouse, catalog and schema. Named
  parameters `:p1`, `:p2`, ...; times are `timestamp_millis(:p1)` with Unix milliseconds,
  `$__interval` is text such as `30 seconds` (for `window()`). Types: `BIGINT` `int64`, smaller
  integers, `FLOAT` and `DOUBLE` `number`, `DECIMAL` `decimal`, `BOOLEAN` `bool`, `DATE` `date`,
  `TIMESTAMP` and `TIMESTAMP_NTZ` (as UTC) `time`, `ARRAY`, `STRUCT`, `MAP` and `VARIANT`
  `json`, everything else `string`.

### InfluxDB: `{"flux": "..."}`, `{"influxql": "..."}` or `{"sql": "..."}`

Exactly one language per query (`influxdb.query_form`): Flux for 1.8 and 2.x, InfluxQL for every
version, SQL for 3.x; another is `influxdb.language_unavailable`. The answer is one frame. Series
over time (Flux tables with `_time` and `_value`, InfluxQL series starting with `time`) become a
`time` field and one value field per series, named like `cpu.usage {host="a"}` with the series'
group key or tags as `labels`; other answers (`SHOW ...`, Flux tables without `_time`) are a table
of their columns. SQL answers are read as JSON lines; columns named `time` and RFC 3339 texts
become `time`.

- Flux is sent to `POST /api/v2/query?org=<organization>`. Macros: `v.timeRangeStart`,
  `v.timeRangeStop` (RFC 3339 times), `v.windowPeriod` (the interval as a duration),
  `v.bucket` (the source's `database` as a string), and `$__timeFrom`, `$__timeTo`,
  `$__interval`, `$__interval_ms`, `$__range`. Refused: calls of `to()` and `wideTo()`
  (`flux.write_refused`), imports other than `array`, `date`, `dict`, `experimental` (and its
  `aggregate`, `array`, `date/boundaries`, `geo`, `query`, `table`), `influxdata/influxdb/schema`,
  `influxdata/influxdb/v1`, `interpolate`, `join`, `math`, `regexp`, `runtime`, `sampledata`,
  `strings`, `system`, `timezone`, `types` and `universe` (`flux.package_not_allowed`), imports
  with an alias (`import r "..."`, `flux.import_form`), the names `to` and `wideTo` anywhere (also
  assigned, passed or read from a package), and the names `host` and `token` as names or keys
  (`host: ...`, `"host": ...`, the shorthand `from(bucket: "b", host)`), which would query another
  server (`flux.remote_not_allowed`); read such a column as `r.host` or `r["host"]`. Code in
  string interpolations (`"${...}"`) is checked too.
- InfluxQL is sent by `GET /query?db=<database>&epoch=ms`, which InfluxDB runs only for reads.
  One `SELECT` without `INTO`, or one `SHOW` (`influxql.*`). Macros: `$__timeFilter` (`time >=
  <from>ms AND time <= <to>ms`), `$__timeFrom`, `$__timeTo` (`<ms>ms`), `$__interval`,
  `$__interval_ms`, `$__range`.
- SQL is sent to `POST /api/v3/query_sql` (`format: jsonl`) and checked like the SQL kinds;
  macros and variables become named parameters (`$p1`), each cast to its type
  (`CAST($p1 AS TIMESTAMP)`, `CAST($p2 AS VARCHAR)`).

Variables in Flux and InfluxQL are allowed only inside strings (`"..."` in Flux, `'...'` in
InfluxQL) and InfluxQL regular expressions (`/.../`), escaped for them; a list becomes `a|b` with
regex characters escaped (`influxdb.variable_outside_string` elsewhere). Kalzit never calls the
write or delete APIs: every request, redirects included, must be one of `GET /ping`,
`GET /health`, `GET /query`, `POST /api/v2/query`, `GET /api/v2/buckets` and
`POST /api/v3/query_sql` below the source's URL (`influxdb.endpoint_not_allowed`).

### Loki: `{"logql": "...", "limit": 1000, "direction": "backward", "instant": false, "minStepMs": 15000}`

A range query by default (`/loki/api/v1/query_range`, step as for Prometheus), an instant query at
`timeRange.to` with `"instant": true`. `limit` (default 1,000, at most 5,000 and the row limit) caps the log
lines; `direction` is `backward` (newest first, default) or `forward`.

- Log queries answer `documents`, one per line, newest first (oldest first going forward):
  `{"time": {"$type": "date", "value": "<ms>"}, "timestampNs": "<ns>", "line": "...", "labels":
  {...}}`, with `metadata` where Loki has structured metadata for the line. When Loki answered
  exactly `limit` lines, `truncated` is set with `documents.limit`: there may be more in the range.
- Metric queries (`rate(...)`, `count_over_time(...)`) answer a frame as Prometheus does.

Macros and variables as for Prometheus (`$__interval`, `$__rate_interval`, `$__range`, ...);
variables only inside quoted strings, a list as `a|b` with regex characters escaped in `=~`, `!~`
and `|~`. Warnings from Loki become `loki.warning` notices. Kalzit sends only GET requests to
`query`, `query_range`, `labels`, `label/<name>/values` and `status/buildinfo` below
`/loki/api/v1/` (`loki.endpoint_not_allowed`), never to push, delete or tail.


### Tempo and Jaeger: a search, `{"traceId": "..."}` or a list

Both trace kinds take a search without a query language, a trace by id and lists
(docs/guide/traces.md):

- **Search**: `{"service": "shop", "operation": "POST /checkout", "tags": {"http.status_code":
  "500"}, "minDuration": "250ms", "maxDuration": "2s", "status": "error", "limit": 100}`. Every
  field is optional for Tempo; Jaeger needs `service`. At most 20 tags (names of letters, digits
  and `._-:/`); durations are a number with `us`, `µs`, `ms`, `s`, `m` or `h`; `status` is `ok`,
  `error` or `unset`. `limit` is the number of traces asked for: 100 by
  default for Tempo, 20 for Jaeger, at most 1,000 (`trace.search_limit` when the source answers
  that many). The answer is a frame, one row per trace: `traceId`, `rootService`,
  `rootOperation`, `start` (time), `duration` (number, unit `ms`), then Tempo's `matchedSpans` or
  Jaeger's `spans`, `errors` and `services` (Jaeger: newest first; the root is the earliest span
  without a reference).
- **Trace**: `{"traceId": "<1 to 32 hex digits>"}` answers the trace in the `trace` shape ("The
  trace shape" below); an id the source does not hold is `trace.not_found`, one that is not hex
  `trace.id_invalid`.
- **Lists** (frames, for variables): Tempo `{"tagValues": "resource.service.name"}` (field
  `value`, the values of a tag in the time range); Jaeger `{"list": "services"}` (field
  `service`) and `{"list": "operations", "service": "shop"}` (`operation`, `spanKind`).

`$name` and `${name}` take a variable's text in every text field. A form is refused when it is
mixed with another (`query.invalid_form`).

**Tempo** (`/api/search`, start and end in Unix seconds). Kalzit writes the search as TraceQL and
answers it as `executedQuery` of the frame, for the UI to show: one span set whose span passes
every field, such as `{ resource.service.name = "shop" && name = "POST /checkout" &&
.http.status_code = 500 && duration >= 250ms && status = error }` (`{}` without fields). Text is
quoted and escaped; a tag without a scope (`span.`, `resource.`, `.`) matches either scope; numbers
and `true`/`false` are compared as they are. TraceQL may also be written directly:
`{"traceql": "...", "limit", "spansPerSpanSet"}` (variables only inside quoted strings, as for
Prometheus, `promql.*` reasons; `tempo.empty` for none). `spansPerSpanSet` is 1 to 100 (default
3). The schema is `labels`: the scoped tags of `/api/v2/search/tags` (intrinsics as they are) with
the values of `resource.service.name` and `name`. Kalzit sends only GET requests to `api/search`,
`api/traces/<hex>`, `api/v2/search/tags`, `api/v2/search/tag/<tag>/values`, `api/echo` and
`api/status/buildinfo` below the URL (`tempo.endpoint_not_allowed`), never to the OTLP receiver or
the admin endpoints. `tenantId` is sent as `X-Scope-OrgID`.

**Jaeger** (the query service's HTTP API, the one Jaeger's UI reads; `/api/traces`, start and end
in Unix microseconds). The status is no parameter: Jaeger 2.x adds the `error` and
`otel.status_code` tags to a span only when it answers, so Kalzit checks the status on the traces
Jaeger found (a span of the service, and operation, with that status) and the limit applies
before that check; `executedQuery` lists the parameters sent and `status=... (checked by Kalzit)`.
In a trace, the first `CHILD_OF`
reference (else the first reference) is the parent, the others become links with the attribute
`jaeger.refType`; the tags `span.kind`, `error`, `otel.status_code`, `otel.status_description`
and `otel.scope.*` (`otel.library.*`) become `kind`, `status`, `statusMessage` and `scope`; logs
become events (`event` field as the name); process tags become `resource`. The schema is `labels`:
the services, each with its operations as values. Kalzit sends only GET requests to
`api/services`, `api/services/<name>/operations`, `api/operations` and `api/traces[/<hex>]` below
the URL (`jaeger.endpoint_not_allowed`).

### Elasticsearch and OpenSearch: `{"lucene": "..."}` or `{"dsl": {...}}`

```json
{ "lucene": "status:500 AND land:$land", "index": "logs-*", "size": 100 }
{ "dsl": { "query": { "term": { "land": "$land" } }, "aggs": { "zeit": { "date_histogram": { "field": "@timestamp", "fixed_interval": "$__interval" } } } } }
```

- `lucene` is a Lucene query string (`query_string`); `dsl` a search body. Send one of them
  (`elasticsearch.query_form`); with neither, every document matches. `index` (an index name or
  pattern list such as `logs-*,metrics-*,-logs-alt`) overrides the source's `index`; one of the
  two is needed (`elasticsearch.index_missing`). `timeField` overrides the source's.
- The time range is always added as a filter on the time field (`range` with `gte`/`lte` in
  epoch milliseconds) next to the query (`bool` with `must` and `filter`); an empty time field
  adds none. `meta.executedQuery` of an aggregation frame is the body as sent.
- Variables in `lucene`: `$name` or `${name}` outside a phrase becomes a quoted phrase
  (`"Öster\"reich"`), a list `("a" OR "b")`; inside a phrase the value is escaped into it (a list
  there is refused). `$__timeFrom` and `$__timeTo` become Unix milliseconds. A `\$` stays as
  written. Variables in `dsl`: a string that is exactly `$name` or `${name}` is replaced by the
  variable's JSON value (a list stays a list, so `{"terms": {"id": "$ids"}}` works); the macros
  `$__timeFrom`, `$__timeTo` (Unix ms), `$__interval` (such as `30s`) and `$__interval_ms` work
  the same way. Values are placed as JSON, never spliced into text, and must be texts, numbers,
  booleans or lists of them, so a variable cannot bring in a script.
- Without aggregations the answer is `documents`: each hit as the server sends it (`_index`,
  `_id`, `_score`, `_source`, and `fields`, `highlight` or `sort` when asked for), with the
  search body as `executedQuery`, the notices `elasticsearch.timed_out` and
  `elasticsearch.shard_failures` as for aggregations, and `documents.limit` when the size was
  lowered to the row limit and the total counts more hits. With aggregations it is a `frame` (see
  [Aggregations](#aggregations)) and no hits are fetched (`size` is 0).

**Read-only.** Kalzit builds every request itself and checks every URL right before sending it,
and again for every redirect the server answers with (a 307 to `_delete_by_query` is refused
before anything is sent there); only these are possible, below the source's URL: `GET /` (cluster
info), `POST /{index}/_search`, `POST /{index}/_count`, `GET /{index}/_mapping`,
`GET /{index}/_field_caps?fields=*` and `GET /_cat/indices[/{index}]?format=json&h=index`, with no
other query parameters (no `scroll`, `pipeline` or `request_cache`). Every other endpoint,
`_update_by_query`, `_delete_by_query`, `_bulk`, `_doc`, scroll, templates, PIT, SQL, EQL and any
method other than these, is refused (`elasticsearch.endpoint_not_allowed`). Index names are
letters, digits and `. _ - * :` per comma-separated part; a part may not start with `_` or be `.`
or `..` (`elasticsearch.index_invalid`), so an index cannot add a path or name an endpoint; date
math names (`<logs-{now/d}>`) are not supported. The search body is checked:

- Top-level keys only from: `query`, `aggs`/`aggregations`, `sort`, `_source`, `fields`,
  `docvalue_fields`, `stored_fields`, `size`, `from`, `track_total_hits`, `search_after`,
  `highlight`, `post_filter`, `min_score`, `script_fields`, `runtime_mappings`, `collapse`,
  `terminate_after`, `track_scores`, `version`, `seq_no_primary_term`, `indices_boost`,
  `rescore` (`elasticsearch.dsl_key_not_allowed`). `timeout` is always set to the query's time
  limit.
- Scripts, anywhere a `script` key appears, must be inline (`"script": "..."` or
  `{"source", "lang", "params", "options"}`), in `painless` (the default) or `expression`, at most
  16 KiB, and must not use the identifier `ctx`. Search scripts read through `doc`, `params` and
  `_source` and cannot change documents; `ctx` is how update and ingest scripts change them, so
  a script that names it is refused whatever it does (`elasticsearch.script_writes`). Stored
  scripts (`"id"`) are refused because their text is not visible to the check
  (`elasticsearch.stored_script`), and so are `scripted_metric` and every `*_script` key
  (`elasticsearch.script_not_allowed`), whose scripts keep state across shards or that sort or
  compute buckets by script (`_script` sorts, `bucket_script`, `bucket_selector`).
- A `wrapper` query (a query in base64, padding optional) is decoded and checked by the same
  rules wherever Elasticsearch reads a query (`query`, `bool` clauses, `post_filter`, `filter`,
  the `filters` of the `filters` and `adjacency_matrix` aggregations, `positive`, `negative`,
  `queries`, `rescore_query`, `highlight_query`, ...). There it must carry JSON (Elasticsearch
  would also read YAML, CBOR or SMILE, which the check cannot): anything else is
  `elasticsearch.wrapper_invalid`. Elsewhere `wrapper` is an ordinary field name, so
  `{"match": {"wrapper": {"query": "abc"}}}` works; should such a value still decode to a JSON
  query, that query is checked too.
- At most 256 KiB and 64 levels of nesting.

**Limits.** `size` (in the query or the body; default 500) is at most the row limit and 10,000.
`track_total_hits` is at most 100,000: `true` means 100,000, a larger number is lowered, without
it 10,000 is sent. The answer is read within the response size limit and the query timeout.

#### Aggregations

Each row of the frame is one path from the top through the bucket aggregations to a deepest
bucket. At most one bucket aggregation per level (`elasticsearch.sibling_buckets`); metric and
pipeline aggregations may sit at any level. `top_hits` is refused
(`elasticsearch.aggregation_not_supported`): query the hits instead. Aggregations of one level
are read in name order.

| Aggregation | Columns |
|---|---|
| `date_histogram`, `auto_date_histogram` | the aggregation's name: the bucket key, `time` (Unix ms) |
| `composite` | `name.source` per source of the key |
| keyed buckets (`filters`, `keyed: true`) | the name: the bucket's name, `string` |
| other bucket aggregations (`terms`, `histogram`, `range`, ...) | the name: `key_as_string` when sent, otherwise `key`; `number` when every key is a number, otherwise `string` |
| single-bucket aggregations (`filter`, `nested`, `reverse_nested`, `global`, `missing`, `sampler`, `children`, `parent`) | none; they only narrow the documents |
| the deepest bucket | `doc_count` (`number`) |
| metrics with `value` (`avg`, `sum`, `min`, `max`, `cardinality`, `value_count`, pipelines) | the name (`number`) |
| `percentiles`, `percentile_ranks` (`values`) | `name.key` per value, such as `p.95.0` |
| other multi-value metrics (`stats`, `extended_stats`, ...) | `name.field` per numeric field, `name.field.sub` one level deeper |

A metric at an outer level repeats on every row below it. A bucket without buckets below it adds
no row. Without bucket aggregations the frame has one row of metrics. A metric that answers no
number (`geo_bounds`) is left out with the notice `elasticsearch.aggregation_skipped`. Rows stop
at the row limit (`frame.row_limit`). `timed_out` and failed shards add the notices
`elasticsearch.timed_out` and `elasticsearch.shard_failures`.

### Files: `{}`

The source names the file, so the query is `{}` (`query.invalid_form` for anything else). The
file is read on every query within the row limit, the response size limit and the timeout: a
huge file costs only what the answer may hold. The time limit is checked before every record and
line (and every megabyte while a JSON file is parsed), and a read whose query went away (time
limit, client gone) stops at the next check. Blank lines count against the response size limit.
A UTF-8 byte order mark is skipped.

- CSV becomes a `frame`. RFC 4180: fields in `"..."` may hold the delimiter, line breaks and `""`
  for a quote; `\n` and `\r\n` end a record; empty lines are skipped; a `"` inside an unquoted
  field is text. A quote that is never closed is `csv.unclosed_quote` (`line`). The delimiter,
  when `auto`, is whichever of `,` `;` tab `|` occurs most often outside quotes in the first line
  (`,` when none). With `header` the first record names the columns (blank names become
  `column_<n>`, repeats get `_2`, `_3`); without it columns are `column_1` ... A row with fewer
  fields has `null` for the rest; extra fields are left out with the notice `csv.extra_fields`
  (`count`). At most 10,000 columns (`csv.too_many_columns`, `max`; the reader stops at the
  field past the cap, before the record is held whole); the header counts against the
  response size limit like the rows. A file with a UTF-16 byte order mark (Excel's "Unicode
  text") is read as UTF-16. A record that is not UTF-8 is read as Windows-1252 (what Excel writes
  on German Windows) with the notice `csv.legacy_encoding`.
- JSON becomes `documents`: the elements of a top-level array, or the value itself as one
  document. The file may be at most 256 MiB (`file.too_large`, `bytes`). An array is read element
  by element, and an element may take at most the bytes the answer has left: the reader counts
  them while the element is read and stops it as soon as it passes them, before it is held whole.
  The first element that does not fit the limits cuts the answer; once the row limit is reached,
  the rest is only checked to be valid JSON. Any other value is parsed whole,
  so it must fit the response size limit (`file.too_large`). Invalid JSON is `file.json_invalid`
  (`detail`). The schema samples the first 1,000 elements, so it works for large arrays too.
- NDJSON becomes `documents`, one per non-empty line, read line by line; an invalid line is
  `file.ndjson_line_invalid` (`line`, `detail`).

#### CSV columns

A column's type comes from all its values that are not blank, in this order:

| Type | When every value is | Value |
|---|---|---|
| `bool` | `true` or `false` (any case) | `true`, `false` |
| `int64` | a whole number, optional sign, no leading zero (`01067` is text, so postal codes stay text), within 64 bits | decimal text, as for SQL |
| `number` | a decimal number: with `decimal: point` `-12.5`, `.5`, `1e3`; with `decimal: comma` `12,5`, `-0,25`, `1.234.567,89` (points group thousands in threes); `auto` reads a column with a comma when any of its values has one, otherwise with a point (so `1.234` is 1.234 unless the column has a comma somewhere) | the number |
| `time` | an ISO 8601 date or date and time (`2026-03-01`, `2026-03-01 10:15`, `2026-03-01T10:15:30.5Z`, `2026-03-01T10:15:30+01:00`) or a German date (`01.03.2026`, `01.03.2026 10:15[:30]`), years 1 to 9999; without an offset UTC | Unix ms |
| `string` | anything else, and a column without values | the text as written |

Blank cells are `null`. Values are trimmed for typing; text keeps its spaces.

### HTTP JSON: `{"path": "...", "params": {...}, "documentsPath": "..."}`

All fields optional (`{}` requests the source's URL as it is).

- `path` is added below the source's URL (`orders/open` on `https://api.intern/v1/` requests
  `https://api.intern/v1/orders/open`, keeping the URL's own query). It must be relative and
  stay below the URL: no leading `/` or `\`, no `.` segments, no segments starting with `..`, no
  percent-encoded dots, slashes, backslashes or percent signs, no scheme, query or fragment
  (`http_json.path_invalid`).
- `params` are added as query parameters: texts, numbers and booleans
  (`http_json.param_invalid`). A value that is exactly `$name` or `${name}` takes the variable's
  value; a list repeats the parameter (`land=AT&land=CH`). A missing variable is
  `http_json.variable_missing`.
- The answer must be JSON (`http_json.not_json`, `status`) with a success status
  (`http_json.status`: `status` and the first 300 characters of the body as `detail`, with the
  source's secrets removed before it is cut).
- `documentsPath` (or the source's) is a dotted path into the answer (`data.items`, numbers
  index arrays: `results.0.rows`); nothing there is `http_json.path_missing` (`path`). The array
  there (or the answer itself) gives one document per element; any other value is one document.
- Only `GET` is sent; the target checks apply to the address and to every redirect (see
  [Connections and targets](#connections-and-targets)). A redirect is followed only when it stays
  on the source's origin at or below its URL, with the same segment rules as `path` (no segment
  starting with `..`, since some servers read `..;` as `..`, no encoded dots, slashes, backslashes or
  percent signs); any other is refused before it is followed (`http_json.redirect_refused`,
  `path`), so an open redirect of the API cannot reach other hosts or paths.
### Neo4j and Memgraph: `{"cypher": "MATCH ..."}`

Over Bolt (4.4 and 5.0 to 5.8), with TLS when `encrypt` is set. Kalzit opens the connection to the
checked address itself and checks the certificate against the host name. Each query runs in a
read transaction (`BEGIN {mode: "r"}`, the source's `database`, a server-side transaction timeout
of the query's time limit) that is rolled back; a query cut by a limit, the time limit or a client
that went away closes its connection, which ends the transaction on the server.

Read-only rules, checked on the tokens of the query (strings, backtick names, comments and
parameters are tokens of their own, so a keyword inside them is never seen):

- Exactly one statement, starting with `MATCH`, `OPTIONAL MATCH`, `WITH`, `UNWIND`, `RETURN`,
  `CALL`, `FINISH`, `LET` or `FILTER`, optionally after `EXPLAIN`, `PROFILE` or `CYPHER` options.
  So administration commands (`SHOW`, `CREATE INDEX`, `DROP`, `GRANT`, `START DATABASE`, Memgraph's
  `STORAGE MODE`, `FREE MEMORY`, `DUMP DATABASE`, ...) are refused.
- Refused anywhere, also inside `CALL {}`, `CALL (x) {}`, `EXISTS {}`, `COUNT {}` and `COLLECT {}`:
  `CREATE`, `MERGE`, `DELETE`, `DETACH`, `NODETACH`, `SET`, `REMOVE`, `INSERT`, `FOREACH`, `LOAD`
  (`LOAD CSV` and Memgraph's loaders), `USE`, `IN TRANSACTIONS` (also `IN n CONCURRENT
  TRANSACTIONS`), `PERIODIC COMMIT`.
- A number or numbered parameter followed directly by letters (`1DELETE`, `LIMIT 1SET`,
  `$1DELETE`) is refused: the database reads the letters as the next word. Hex (`0x1F`), octal
  (`0o17`), exponents (`1e-3`) and `_` in numbers are fine. Line comments also end at U+0085,
  U+2028 and U+2029.
- Function calls must be built-ins (`count`, `toUpper`, `date`, `shortestPath`, ...) or start with
  an allowed namespace: `date.`, `datetime.`, `localdatetime.`, `localtime.`, `time.`,
  `duration.`, `point.`, `vector.similarity.`, and APOC's pure helpers (`apoc.coll.`,
  `apoc.text.`, `apoc.map.`, `apoc.math.`, `apoc.convert.`, `apoc.date.`, `apoc.temporal.`,
  `apoc.number.`, `apoc.agg.`, `apoc.label.`, `apoc.hashing.`, `apoc.meta.cypher.`,
  `apoc.node.degree`, `apoc.node.labels`, `apoc.rel.type`, `apoc.util.md5` and `sha*`).
  Everything else is refused, among it `apoc.cypher.*` (which runs Cypher given as text),
  `apoc.load.*`, `apoc.export.*`, `apoc.periodic.*`, `apoc.trigger.*`, `apoc.schema.*`, `dbms.*`
  and `db.*`.
- `CALL` of a procedure only from this list (case does not matter): `db.labels`,
  `db.relationshipTypes`, `db.propertyKeys`, `db.schema.visualization`,
  `db.schema.nodeTypeProperties`, `db.schema.relTypeProperties`, `dbms.components`,
  `schema.node_type_properties`, `schema.rel_type_properties`, `gds.version`, `gds.graph.list`;
  the `stream` and `stats` modes of the Neo4j GDS algorithms in `GDS_ALGORITHMS`
  (`server/src/datasources/cypher.rs`), also as `gds.alpha.` and `gds.beta.`; the Memgraph MAGE
  procedures in `MAGE_PROCEDURES` (`community_detection.get`, `pagerank.get`, ...). GDS `write`,
  `mutate` and `estimate` modes and every other `gds.graph.*` procedure are refused, as are GDS
  1.x anonymous projections (`nodeQuery`, `relationshipQuery`, `nodeProjection` or
  `relationshipProjection` in the arguments) and the settings `sudo`, `concurrency`,
  `readConcurrency` and `writeConcurrency` (GDS's memory check and default concurrency apply). A
  GDS algorithm's arguments must read `('graph')` or `($graph)`, optionally followed by a
  configuration written as a map literal (`, {maxIterations: 20}`), so every key is in the text
  (`cypher.gds_arguments` otherwise). `gds.graph.list` answers the configuration of every graph
  the login can see, including the Cypher of a Cypher projection. `cycles.get` and
  `node_similarity.*` of MAGE are not on the list (exponential or quadratic work). Allowed functions add `gds.util.asNode`,
  `gds.util.asNodes`, `gds.util.nan`, `gds.util.infinity`, `gds.util.isFinite`,
  `gds.util.isInfinite` and `gds.similarity.*`; `gds.graph.project` as a function is refused.
- A word counts as a keyword unless it is in backticks, follows `.` or `:`, or is followed by
  `:` (a map key). A label or property named like a keyword works as `n:Set`, `n.create` or
  `{create: 1}`; elsewhere, such as after `|` in a label expression, write it in backticks.

Neo4j enforces the read transaction on the server (a write answers `query_rejected` with
`query.write_refused`). Memgraph accepts it but does not enforce it, so the user's privileges
decide. On every new connection, before reusing a pooled connection checked more than a minute
ago, and on Test connection, Kalzit probes them:

- `CREATE`, `MERGE`, `SET`, `REMOVE`, `DELETE`: each clause on `MATCH (n) WHERE false` (which
  matches nothing) in a transaction it rolls back.
- `READ_FILE`: `LOAD CSV` of a file that does not exist, on no rows, rolled back.
- `AUTH`, `TRIGGER`, `STREAM`, `CONFIG`: `SHOW USERS`, `SHOW TRIGGERS`, `SHOW STREAMS`,
  `SHOW CONFIG`, which change nothing.

Memgraph checks privileges before it runs a query, so a read-only user is refused each one, and a
user who has them gets an empty result and nothing changes. A replica (or read-only instance) refuses
writes the same way, so it counts as read-only. A user with any of these privileges is refused
(`memgraph.user_can_write`) unless `allowWriteCapableUser` is set; Memgraph Community has no
read-only users, so there the setting is needed, Test connection answers
`health.connected_write_capable`, and only the query check keeps queries read-only.

Not covered by the probes: privileges without a harmless probe (`MODULE_WRITE`, `DURABILITY`,
`REPLICATION`, `STORAGE_MODE`, `FREE_MEMORY`, `INDEX`, `CONSTRAINT`, `DUMP`, multi-tenancy and
impersonation), label-based (fine-grained) permissions, which can allow writes on some labels only,
and a privilege granted after the last check (at most a minute on a pooled connection). The query
check refuses the statements behind all of them.

Communities: `{"communities": {"nodeIds": ["...", ...]}}` (1 to 100,000 ids) answers a frame of
`id` (text) and `community` (number) for the given nodes and the relationships between them,
computed by the database: Memgraph runs MAGE's `community_detection.get_subgraph` in one read
query (ids must be numbers); Neo4j runs GDS Louvain on a graph projected with
`gds.graph.project` from those nodes under a name made for the request
(`kalzit-communities-<uuid>`), and drops it after the stream, whether or not the stream
succeeded. The three run in a task of their own, so a request given up halfway (a closed tab, a
timeout) still drops its graph. Each source runs one community request at a time; before it
projects, it drops the `kalzit-communities-*` graphs `gds.graph.list` shows that were created
more than the request's time limit plus 10 minutes ago (`creationTime`, by the database's clock),
left by a request whose connection broke or a server that stopped. A younger graph may belong to a
request still running on another Kalzit server sharing the database, so it stays. The query texts are fixed in the
server; the ids and the graph name are parameters. Like a Cypher query it is a free query and
needs `datasources:query` on the source. A database without GDS (2.4 or later) or MAGE answers
its own error; the graph panel then goes without.

Parameters: variables are bound as Cypher parameters (`$name`), never spliced into the text, so
a value such as `Ana' OR 1=1 //` stays one string and matches nothing. Types are kept: text stays
a string, a JSON number an integer or float, `true`/`false` a boolean, and a multi-value
variable (a list) a list, for `WHERE c.id IN $ids`. A value picked in the UI or set by a click is
text; compare with `toInteger($id)` or `toString(c.id)` when the property holds numbers. A
parameter without a value is refused (`cypher.variable_missing`), as is an object
(`cypher.variable_type`).

A parameter inside a dynamic label or relationship type (`n:$($label)`, `[r:$any($types)]`,
`$all(...)`, Neo4j 5.26 and later) or a dynamic property key (`n[$key]`, also any subscript right
after an expression, such as a list index `list[$i]` or slice) names what the query reads, like
`${x:identifier}` in SQL, so the same rule applies: on a dashboard only `constant` and `custom` variables may be used there,
since only their values are listed in the dashboard; any other variable, and a macro, answers
`cypher.variable_identifier`. In Explore every variable is the caller's own and may be used.

Macros: `$__timeFrom`, `$__timeTo` (UTC DateTime values), `$__timeFromMs`, `$__timeToMs` and
`$__interval_ms` (integers). `meta.executedQuery` of a frame is the query as sent.

### TigerGraph: `{"gsql": "INTERPRET QUERY ..."}` or `{"installed": "name"}`

Both take `params` (an object), and each declared parameter that has no value there takes the
dashboard variable of the same name. Variables never become GSQL text: a variable the query does
not declare is not sent, and `$name` or `${name}` written into the GSQL code is refused
(`gsql.variable_text`) with the hint to declare a parameter instead; inside a string it is plain
text. A multi-value variable fills a `SET`, `BAG` or `LIST` parameter and is refused for a single
value (`tigergraph.param_type`), before anything is sent.

- Interpreted queries go to the GSQL server with the user and password: 4.x
  `POST /gsql/v1/queries/interpret?graph=<graph>`, 3.x `POST /gsqlserver/interpreted_query`. The
  text is one `INTERPRET QUERY (...) FOR GRAPH <graph> { ... }`; `FOR GRAPH` is required (3.x
  takes the graph from it), and another graph than the source's is refused. Every request and
  passes the target checks, and no TigerGraph request follows a redirect: a redirect answers
  `tigergraph.redirect_refused` (`path`), so a body or secret never reaches another URL and a
  query never another endpoint on the same server (an installed query outside
  `approvedQueries`, user management).
- Installed queries go to REST++ `GET /query/<graph>/<name>` with a token. With `secret`, the
  token comes from it (4.x `POST /gsql/v1/tokens`, 3.x `POST <restppUrl>/requesttoken`); without
  it, 4.x issues one for the user and password, and 3.x calls REST++ without a token (for servers
  without REST++ authentication). A token is replaced a minute before it expires, and once more
  when REST++ answers 401.
- The time limit goes along as `GSQL-TIMEOUT`, the size limit to REST++ as `RESPONSE-LIMIT`.
- Parameters are typed REST++ query parameters from the declared types: `INT`, `UINT`, `FLOAT`,
  `DOUBLE`, `BOOL`, `STRING`, `DATETIME` (text `YYYY-MM-DD HH:MM:SS`, passed on as written, or
  Unix milliseconds, turned into that text in UTC),
  `VERTEX<T>` (the id), `VERTEX` (`{"type": ..., "id": ...}`), `SET`/`BAG`/`LIST` of them (a list,
  sent as repeated values). `INT` takes the 64-bit signed range and `UINT` the unsigned one; a
  number outside it is refused, never wrapped. A value that does not fit is refused (`tigergraph.param_type`), as is
  a name the query does not declare. For an approved query whose text cannot be read, the
  declared parameters and their types come from its info (`GET /gsql/v1/queries/info`, readable
  for a `queryreader`), with the same typing, refusals and dashboard variables. On 4.x this fails
  closed: when the info cannot be read, or lacks `graphUpdate` or the parameters, the query is
  refused (`tigergraph.query_info_unreadable`). Only 3.x, which has no query info, sends the values
  as given (lists repeated, `{"type", "id"}` as a vertex), untyped and without dashboard variables. A space in
  a value goes as `%20` and a `+` as `%2B`: REST++ keeps a literal `+` as a plus sign.
- The query picker (`queries` in the schema) lists the graph's queries from
  `GET /gsql/v1/queries/info?graph=<graph>`, which a `queryreader` may read (4.2 answers it with
  an empty list from `GET /gsql/v1/queries`), plus the approved names.

What a real TigerGraph 4.2.5 (Community Edition) does, checked every night by
`.github/workflows/tigergraph-nightly.yml` (setup in `.github/tigergraph/`, tests in
`server/tests/tigergraph_real.rs`):

- A `queryreader` may read its own user record (`GET /gsql/v1/users/<user>`; `results` is one
  object with `roles` and `privileges` per graph, `"1"` for global) and run `SHOW USER`. Its
  privileges are `READ_SCHEMA`, `READ_LOADINGJOB`, `EXECUTE_LOADINGJOB`, `READ_DATA`,
  `APP_ACCESS_DATA` and `READ_POLICY` (the nightly's step "Raw answers of the endpoints Kalzit
  calls", "own user record" and "role queryreader", first seen in run 40463241963;
  `reader_reads_graphs_and_frames` passes Test connection with that user). Kalzit therefore
  allows `APP_ACCESS_DATA` (reading data in TigerGraph's own apps) and `READ_POLICY` (reading
  access policies); both only read.
- It may run interpreted queries; no `EXECUTE_QUERY` grant is needed. A query that writes is
  refused by the server (403, `DELETE_DATA [MISSING]`), both interpreted and installed.
- It may not read a query's text (`GET /gsql/v1/queries/<name>` answers 403,
  `READ_QUERY [MISSING]`), so with a plain `queryreader` installed queries run only when approved
  by name. It may read the query info, whose `graphUpdate` tells whether a query changes data.
- REST++ authentication is off in a fresh Community Edition: then REST++ runs any installed query,
  writing ones too, for anyone who reaches it, and the reader user protects nothing there. Turn it
  on (`gadmin config set RESTPP.Factory.EnableAuth true`, `gadmin config apply -y`,
  `gadmin restart restpp -y`); with it, a call without a token answers 403. Test connection warns (`tigergraph.auth_disabled`) when REST++ answers without a token.
- TigerGraph's own HTTPS (`Nginx.SSL.Enable`) needs an Enterprise license; the Community Edition
  refuses it. HTTPS with `caCert` is tested through a reverse proxy in front of it.
- 3.x is not tested against a real server (no 3.x image is published for free use); its paths
  are tested against the fake only.

Read-only rules:

- The user must be a reader. Kalzit reads its roles and privileges when it sets up the
  connection (after every change of the source and every ten minutes) and in Test connection:
  4.x `GET /gsql/v1/users/<user>`, and when that is not allowed, and on 3.x, the fixed command
  `SHOW USER`. Allowed are only the privileges `READ_SCHEMA`, `READ_LOADINGJOB`,
  `EXECUTE_LOADINGJOB`, `READ_DATA`, `APP_ACCESS_DATA`, `READ_POLICY`, `READ_QUERY` and
  `EXECUTE_QUERY` (on any graph, per-query grants included), or, when
  only roles are known, the role `queryreader` (global roles and roles on the source's graph).
  Anything else, or a superuser, refuses the source (`tigergraph.user_can_write`). The built-in
  `queryreader` role includes `EXECUTE_LOADINGJOB`; Kalzit never runs loading jobs, but a custom
  role without it is safer.
- The GSQL text is parsed; what does not parse is refused. Allowed is exactly one query body
  with declarations, accumulators, vertex set seeds, `SELECT` blocks, `PRINT`, `IF`, `WHILE`,
  `FOREACH`, `CASE`, `BREAK`, `CONTINUE`, `RETURN` and calls of built-in functions. Refused, also
  inside `ACCUM` and `POST-ACCUM`: `INSERT INTO`, `UPDATE`, `DELETE`, assignments to attributes
  (`v.age = 1`, `e.weight += 1`), `PRINT ... TO_CSV` and `FILE`, `CREATE`, `ALTER`, `DROP`, `RUN`
  (loading jobs, schema changes), `INSTALL`, `GRANT`, `REVOKE`, `CLEAR`, `USE`, `LOAD`, `EXPORT`,
  `IMPORT`, calls of functions and methods outside a fixed list of built-ins (so calls of other
  queries, user-defined functions, `SelectVertex` and `evaluate`, and methods such as
  `setAttr`), characters outside ASCII outside strings, `#`, `\"` inside strings, `'` anywhere but
  right after an accumulator (`@@total'`), and a `TYPEDEF` named like a built-in, this or another
  query or a name used before it; when the graph's query names cannot be read (3.x, or a user
  without the right to list them), every `TYPEDEF` is refused. Global (`@@`) and vertex (`v.@x`) accumulators live for
  one run and are allowed.
- An installed query runs only when its text can be read and passes the check (the result of a
  check is kept for a minute), or when its text cannot be read and its name is in
  `approvedQueries`. An approved query that TigerGraph marks as changing data (`graphUpdate` in
  its info, 4.x) is refused (`tigergraph.query_writes`), as is one whose info says nothing about it
  (`tigergraph.query_info_unreadable`); otherwise only the reader user protects the data, which
  needs REST++ authentication on. The outcome for an approved query is kept for a minute like a
  checked text, so a query changed to write within that minute can still run once more, refused
  by the reader user when REST++ checks tokens. While REST++ answers without a token (seen when
  the connection is set up, at most every ten minutes) a clean outcome is not kept: the info is
  read before every run.
- Kalzit never calls REST++ upsert, delete or loading endpoints.

### TigerGraph explorer: `{"explore": {"op": ...}}`

GSQL has no generic expand, so the graph explorer sends a form and the server writes the
interpreted GSQL from the graph's schema (read with the source's user, kept for a minute). Names
come from the schema only, the vertex id goes in as a typed parameter (`VERTEX<Type>`), the numbers
are bounded; the generated text then passes the same read-only check and runs on the same
interpret endpoint as any interpreted query, with the user's rights (`datasources:query`). No
other field (`params` included) may stand next to `explore` (`query.invalid_form`).

| `op` | Fields | Answer |
| --- | --- | --- |
| `neighbours` | `node` (`Type:id`), `edgeTypes` (default all), `direction` (`out`, `in`, `both`; default `both`), `limit` (1-200, default 25), `skip` (0-10,000) | `graph`: the vertex, up to `limit` neighbours after the `skip` best connected (by out-degree, then TigerGraph's internal id, so "load more" continues), and the edges between it and them |
| `count` | `node`, `edgeTypes`, `direction` | `frame` with `total`, the distinct neighbours the same step reaches |
| `nodes` | `ids` (1-1,000 `Type:id`), `edges` (default `false`) | `graph`: the vertices, with `edges` also every edge between them. Ids of a type the schema no longer has are left out (notice `tigergraph.explore_nodes_skipped`), ids the graph no longer holds are skipped by `to_vertex_set` (notice `tigergraph.explore_nodes_missing`); only when no id has a known type is the form refused |

Directions: an undirected edge type is followed in every direction; a directed one along its
direction (`E>`) for `out`, and against it for `in` only through its reverse edge type (`R>`, for
edge types created `WITH REVERSE_EDGE`). An edge reached through a reverse type comes back as the
edge itself (type and ends), so it merges with the same edge seen from the other side. A directed
type without a reverse type is left out against its direction, and the answer carries the notice
`tigergraph.explore_no_reverse_edge`. Unknown names are refused before anything is sent
(`tigergraph.explore_type_unknown`), as is an id without a type (`tigergraph.explore_node`).

### TigerGraph: graph steps in the database

GSQL has no subqueries, so a TigerGraph query cannot be wrapped as a Cypher query is. Where every
`PRINT` of an interpreted query prints only vertex set variables (`PRINT A, B;`), its result is the
union of those sets, and **count labels** (`countLabels`) runs in TigerGraph: each such `PRINT`
collects its set into an accumulator, and the query prints the number of vertices per type at the
end, over the whole result instead of the vertices Kalzit holds after the node limit. The step's
place is then `ranIn: database`. Every other query (edges, accumulators, projections printed, an
installed query) and every other step runs on the server as before; a rewritten text TigerGraph
refuses falls back to the query as written.

### TigerGraph: algorithm steps in the database

Algorithm steps run in Kalzit's own read-only variants of TigerGraph's library queries
(`server/src/datasources/tigergraph/algorithms.gsql`, version 2): `kalzit_pagerank` (PageRank),
`kalzit_wcc` (weakly connected components), `kalzit_kcore` (core numbers), `kalzit_triangles`
(triangles and local clustering) and `kalzit_reachable` (reachable within `maxHops`). They take
the result's vertices as a set and the edge types the step reads, compute on the edges of those
types between those vertices, keep everything in accumulators of their own run and only `PRINT`:
no attribute and no file is written. Every other algorithm step runs on the server with its reason
(`algorithm.not_in_library`, `algorithm.enumerating`, `algorithm.option` for a weight or for
`out`/`in` when the result has undirected edges).

Before a run the variant must be installed with exactly the parameters of that file (TigerGraph
4.x only), and pass the rules of any installed query: with the install access below, its text must
have the checksum Kalzit stored when it installed it (read with the install access, which the query
access may not do; a verified checksum is trusted for two minutes and forgotten at every install,
update or removal) and TigerGraph's info must say it does not change data (`graphUpdate: false`);
installed by an administrator instead, its text must be readable and pass the GSQL check, or it
must be approved by name with `graphUpdate: false`. The query access (the `queryreader`) runs it,
on REST++ with the parameters as JSON in the body. The variant answers the number of edges it
computed on; when that differs from the result, the database holds other edges between those
vertices and the server computes the step (`algorithm.subgraph_differs`), so both ways answer the
same. A variant that is missing or cannot be shown to only read is not asked again for ten
minutes (`algorithm.not_installed`, `algorithm.not_verified`, `algorithm.changed_in_database`).

### TigerGraph: the install access and Kalzit's algorithm queries

Kalzit can install its algorithm queries itself, through a second access of the source, off by
default: the switch `installAlgorithms` and `installUser` (settings, admin level like a target) and
the secret `installPassword` (in Kalzit's encrypted secret store; setting it needs the admin level
too, `datasource.target_change_forbidden`). The install access must be another user than the query
access (`settings.install_user_same`) and may hold exactly the privileges installing needs:
`READ_SCHEMA` (compiling), `READ_QUERY` (the checksums), `CREATE_QUERY`, `DROP_QUERY`,
`INSTALL_QUERY` and `READ_DATA` (TigerGraph 4.x asks for it to create a query that reads the
graph). It never runs a query, so `EXECUTE_QUERY` is refused, as is every privilege that writes
data or the schema, and since Kalzit replaces a query by dropping and creating it, `UPDATE_QUERY`
is not needed. Kalzit reads its user record (`GET /gsql/v1/users/{installUser}`) before every use
(again after a minute; always afresh before an install, update or removal) and fails closed: it
refuses superuser (also when the record does not say), the built-in roles `superuser`,
`globaldesigner`, `admin`, `globaladmin`, `designer` and `architect`, and any privilege beyond the
six, wherever it stands under `privileges` (`tigergraph.install_user_too_much`; the one exception
is `OWNER` directly on Kalzit's five queries in the source's graph,
`privileges.<graph>.childPermissions.<kalzit_name>`, exact names only, which TigerGraph 4.x gives
the user that created them), and an unreadable record or one whose privileges lack `CREATE_QUERY`
(`tigergraph.install_user_unverifiable`). On TigerGraph 4.x the user who creates a query owns it
and may read, install and drop it, so `CREATE_QUERY` and `READ_DATA` on the graph are all it needs
(Kalzit allows `READ_DATA` but does not require it; TigerGraph asks for it when creating the
queries). As owner, TigerGraph would also let that user run Kalzit's five read-only queries;
Kalzit never runs a query with the install access. It is used for nothing else than installing,
updating and removing Kalzit's queries and reading their texts; the query access stays a reader,
never installs, and runs them.

`GET /api/orgs/{orgId}/datasources/{id}/tigergraph/algorithms` (`datasources:read` on the source)
answers `TigerGraphAlgorithms`: `installCredential` (whether the switch and the install access are
set), `version`, per query its `name`, `state` and Kalzit's `gsql` for this graph. Only for who may
install (`datasources:write` for the organization or an `admin` grant on the source) does it use
the install access and add the exact script an install (`install`, `installChecksum`) or a removal
(`remove`, `removeChecksum`) would run; for everyone else installed queries show as `present` and
there are no scripts. States: `missing` (not installed), `current` (installed and unchanged, byte
for byte the current text), `older` (an older version of the text Kalzit installed: not run until
an administrator confirms the update), `changed` (installed by Kalzit, then changed in the
database: not run), `foreign` (a query of that name with another text that Kalzit did not install,
an older version of Kalzit's text included: never run, replaced or removed by Kalzit), and
`present` (as said). A `changed` query blocks the install like a `foreign` one, unless the status is
asked with `?replaceChanged=true`: then the script also replaces it, says so in its first line, and
`replaceChanged` is `true`.

`POST .../tigergraph/algorithms` with `{"checksum": "<installChecksum>"}` (and
`"replaceChanged": true` for the script that replaces changed queries) installs or updates: missing
queries are created, Kalzit's own older ones (and changed ones when asked) dropped and created
again, current ones left alone, then they are installed. `DELETE .../tigergraph/algorithms` with
`{"checksum": "<removeChecksum>"}` drops the queries Kalzit installed itself, never another query.
Both need `datasources:write` for the organization or an `admin` grant on the source
(`datasource.install_forbidden`) and run only the script whose checksum the request carries
(`tigergraph.install_script_changed` otherwise); nothing is installed while a `foreign` query has
one of the names (`tigergraph.install_name_taken`) or, without `replaceChanged`, while one is
`changed` (`tigergraph.install_changed_query`). After an install every query must be `current`
(`tigergraph.install_failed` otherwise). One install or removal runs per source at a time on a
server; another one meanwhile is answered at once with `tigergraph.install_busy`. Meanwhile no
algorithm step of the source runs in the database: it runs on the Kalzit server with
`algorithm.busy`, which is not remembered, so the next run asks the database again. The status
only reads and takes no lock. Kalzit stores name, version and checksum of each query it installed in its own
database. A Kalzit update with a new version of the texts replaces nothing on its own: the older
queries stop running in the database (`older`) until an administrator confirms the update. With the
install access, only a query with Kalzit's exact current text runs: one Kalzit installed against the
stored checksum, any other only when its text is the current one. The install access cannot be set
through provisioning files: `installPassword` there must refer to the stored value
(`store: true`). Audit actions: `datasource.algorithms_installed`,
`datasource.algorithms_updated`, `datasource.algorithms_removed` (also when they fail, with the
reason; never the GSQL), `datasource.install_access_stored` (user and whether a password was
stored, never the password) and `datasource.install_switch_on` / `datasource.install_switch_off`,
also when a source is created or changed through provisioning.

### TigerGraph: GSQL completion

The schema route answers TigerGraph sources with `gsql` next to the flat lists (`GsqlSchema`):
`vertexTypes` with their primary id and attributes with types, `edgeTypes` with `directed`, the
vertex type `pairs`, the `reverse` edge type, the `directions` they can be followed in (`undirected`,
`out`, `in`) and their attributes, and GSQL's `accumulators` (name, type parameters, a snippet).

### Graph steps

A query item may carry graph steps (`"steps": [...]`, the forms in docs/api/settings-dashboards.md,
"Graph steps"): steps of that query only (their `frame` is its `refId`), graph steps and the trace
steps ("The trace shape" below) only (`422 validation`, reason
`query.steps`), at most 50. The answer is the result after them, and
`steps` says where each ran:

```json
{ "refId": "A", "datasourceId": "...", "query": { "cypher": "MATCH (k:Kunde)-[r:KAUFTE]->(p) RETURN k, r, p" },
  "steps": [{ "id": "s1", "type": "sharedNeighbours", "frame": "A", "label": "Kunde", "via": "Produkt", "min": 2, "limit": 10 }] }

"A": { "result": { "shape": "frame", "frame": { ... } },
       "steps": [{ "id": "s1", "ranIn": "database" }] }
```

- `database`: Neo4j and Memgraph run the first graph step themselves, over the whole result of
  the query rather than the nodes Kalzit holds after its node limit. The query runs unchanged
  inside `CALL { }`, followed by the step's aggregation; the generated Cypher passes the same
  read-only check and parameter rules as any query, and `executedQuery` shows it. This works when
  every column of the query's last `RETURN` is a variable or has `AS name`; `RETURN *`,
  expressions without a name, `UNION`, `EXPLAIN`, `PROFILE` and a `CYPHER` prefix keep the step on
  the server. The database reads the query's rows up to the same row limit as the server and
  says when it cut them (`rowsTruncated`, or a cut graph, with the notice `graph.row_limit`).
  Shared neighbours count their pairs first and are made in the database only within the
  server's cell budget. The source gets half of the query timeout for the step; when it cannot
  run the generated query in that time, or at all (an older version), the query runs as written
  and the server runs the step, and that source is not asked again for that query for ten
  minutes.
- `server`: every other graph step, on the result as the query answered it.
- A step that fails carries `error` (an error body, reason `steps.*`); the result is the one
  before it, and the steps after it do not run. A stored step that no longer passes the checks
  answers `steps.invalid` the same way; the panel still shows the result before it.

A dashboard's stored queries carry their panel's enabled graph steps the same way; exports run
them before the panel's other steps. Since they run in the data source with the query, adding or
changing a graph step of a stored query (on a dashboard, a library panel or a saved analysis)
needs `datasources:query` on its source, as changing the query does.

### Graph results

Graph kinds answer `graph` when the result holds graph elements and `frame` otherwise:

| Source | Becomes `graph` | Node `id` | Edge `id` |
|---|---|---|---|
| Neo4j, Memgraph | columns holding nodes, relationships, paths, or lists of them (the first record with a value decides) | the element id (Bolt 4.4: the number as text) | the element id |
| TigerGraph | printed vertex sets and edges (`PRINT R`, `PRINT @@edges`), also inside lists | `Type:id` (split at the first `:`) | `Type:<from>-><to>`; undirected `Type:<a>--<b>` with the ends in sorted order; a parallel edge with other attributes gets `#2`, `#3` |

- Each node and edge appears once. An edge whose end node is not in the result gets a node with
  only its id (and its type for TigerGraph), completed when the node itself arrives.
- Paths stay paths: `paths` lists the node and edge ids in walking order (a relationship walked
  against its direction keeps its own `from` and `to`).
- `schema` holds the labels, edge types and property keys per label of the answer.
- Columns or printed values without graph elements next to them are not part of the graph; a
  `graph.columns_omitted` notice names them. Query them separately for a table.
- Without graph elements the answer is a `frame`: per column one type when all values share it
  (`int64` for integers, `number`, `string`, `bool`, `time` for dates and date-times), else
  `json`. A TigerGraph result that prints one list of objects has a row per object, otherwise one
  row with every printed value. An empty Cypher result is an empty frame with its columns.
- Property values keep their types: integers beyond 2^53 as `{"$type": "int64", "value"}`, NaN
  and infinities as `{"$type": "float"}`, `{"$type": "date" | "time" | "localTime" |
  "localDateTime" | "dateTime" | "duration", "value"}` in ISO 8601 (a `dateTime` with a zone name
  is the UTC instant with `"zone"`), `{"$type": "point", "srid", "x", "y"[, "z"]}`,
  `{"$type": "binary"}` (base64); nodes and relationships inside frame values as
  `{"$type": "node" | "edge", ...}`.
- Hitting `maxNodes`, `maxEdges` or the response size limit stops reading: `truncated` is
  `{"limit", "reason"}` with `graph.node_limit`, `graph.edge_limit` or `graph.size_limit`, and a
  notice says the same.

### ArangoDB: `{"aql": "FOR ..."}`

One AQL query. Bind parameters carry every value: `@name` takes the dashboard variable `name`
(any JSON value), `@__timeFrom` and `@__timeTo` the time range in Unix milliseconds,
`@__interval_ms` the interval; `@@name` (a collection) takes only a variable that may be an
identifier and whose value is a collection name (`arangodb.variable_identifier`). Kalzit refuses
`INSERT`, `UPDATE`, `REPLACE`, `REMOVE`, `UPSERT`, user-defined functions, `CALL` and `APPLY`
(`arangodb.write_refused`, `arangodb.user_function`, `arangodb.function_refused`), then lets
ArangoDB parse the query (`POST /_api/query`, which runs nothing) and refuses it when the syntax
tree has any of them. The query runs through a streaming cursor (`maxRuntime` is the query
timeout), batch by batch until the row limit; a cursor left early is deleted.

Results with edges (documents with `_from` and `_to`) or traversal paths (`{vertices, edges}`)
are a `graph`: a node's id is its `_id`, its label its collection, its properties the document
without `_id` and `_rev`; an edge's type is its collection; paths stay paths. Values that are
neither, next to them, are named in `graph.columns_omitted`. Every other result is `documents`,
values that are not objects as `{"value": ...}`. The schema is `graph`: document collections as
labels, edge collections as edge types, property keys from a sample of each collection.

### Gremlin: `{"gremlin": "g.V()..."}`

One traversal from `g`, parsed and checked by Kalzit and sent as GraphSON 3.0 bytecode
(`op: bytecode`) under `ReadOnlyStrategy`, never as a script. It starts with `V()`, `E()` or
`inject()` and uses only reading steps; anonymous traversals (`__.out()`, or `out()` inside a
step), predicates (`P.gt(5)`, `gt(5)`, `TextP.containing('a')`, `.and()`, `.or()`) and the tokens
of `T`, `Order`, `Scope`, `Column`, `Direction`, `Pop` and `Operator` are allowed. A name that is
none of these is a dashboard variable whose value goes into the bytecode (`__timeFrom`,
`__timeTo` and `__interval_ms` are the macros). A trailing `.toList()` is dropped; `.next()`
becomes `limit(1)`. The traversal source is the setting `traversalSource` (alias `g`); the query
timeout is sent as `evaluationTimeout`.

Vertices, edges and paths of them are a `graph` (ids as text, the label as the node's label).
Elements that arrive without properties (servers that send references only, such as Gremlin
Server's sample configurations with `ReferenceElementStrategy`) get them from a second reading
traversal, `g.V(ids).elementMap()` or `g.E(ids).elementMap()`, for at most 10,000 of each kind;
when that fails they stay as they came. Any other result is `documents` (maps as objects with `T` keys as `id` and `label`, other values
as `{"value": ...}`). The schema is `graph`: vertex and edge labels, and property keys of a
sample.

### Couchbase: `{"sqlpp": "SELECT ..."}`

One SQL++ (N1QL) `SELECT` statement, sent to `POST /query/service` with `readonly: true`.
Named parameters carry every value: `$name` takes the dashboard variable `name`, `$__timeFrom`
and `$__timeTo` the time range in Unix milliseconds, `$__interval_ms` the interval; positional
ones are refused. Each result row is a document (values that are not objects as `{"value":
...}`). The schema is `collections`: every `bucket.scope.collection` of `system:keyspaces` (only
the source's `bucket` when it is set) with its indexes, and fields from a sample of the first 50
collections that can be read.

### Jira: `{"result": "issues", "jql": "..."}`

Jira Cloud (REST v3) and Data Center or Server (REST v2), both with Agile 1.0 for boards and
sprints. The settings are `deployment` (`cloud` or `datacenter`), `url` (the site; plain `http`
is allowed, with the form's warning), on Cloud `email` with the secret `apiToken` and `scopedToken` for
an API token with scopes (then requests go to `https://api.atlassian.com/ex/jira/{cloudId}`, the
cloud ID read from the site's `/_edge/tenant_info`), on Data Center the secret
`personalAccessToken`, `caCert` and `tlsSkipVerify` (see the settings above); `maxIssues`
(default 1,000, at most 10,000) and `hideWorklogPeople`. Fields with `showWhen`
in the kind list are shown only while that field (`deployment`) has that value.

The query has one result kind (`result`) and so one shape: `frame`, except `links` (`graph`):

- `issues`: one row per issue of the JQL (`jql`), the key first (label `link`: the address
  issues open at), then the fields of `fields` by id (default `summary`, `status`, `priority`,
  `assignee`, `created`), named as Jira names them, with the id as the label `field`. Times are
  `time`, dates `date`, numbers `number`, list fields `json` lists, everything else text (a
  person's display name, an option's value, rich text as plain text). At most `limit` issues
  (default the source's `maxIssues`, at most 10,000), read in pages of 100.
- `timeseries`: `time` and one number per series of `series` (`created`, `resolved`, `open`;
  default the first two) per `interval` (`hour`, `day`, `week`) in the Jira account's time
  zone. Kalzit reads only `created` and `resolutiondate` of the issues created or resolved in
  the range and counts on the server; more than 10,000 matches stop the query
  (`jira.series_too_many`). `open` goes on from the issues open at the range's start.
- `sprints`: one row per sprint of `board` in `sprintState` (`all`, `active`, `closed`,
  `future`), newest first, at most 100, with the number of issues and of done issues (of the
  JQL's issues when it is set).
- `worklogs`: one row per worklog entry started in the range of the JQL's issues (issue, person,
  started, duration in seconds, comment), at most 5,000; with `hideWorklogPeople` the seconds per
  issue and day without names.
- `links` (`graph`): the JQL's issues (at most `limit`, default and largest 500) as nodes with
  their issue type as label and `key`, the fields of `fields` by their Jira names and `outside`
  (`false`) as properties; issue links as directed edges from the outward end, typed by the
  link's outward name (`blocks`) with `kind` `link`, `name`, `outward` and `inward`; with
  `hierarchy` (default on) parents and subtasks as edges `parent of` (`kind` `hierarchy`).
  `linkEdges` (default on) leaves links out when off. Linked issues the JQL does not match come
  with what Jira carries in the link (key, summary, status, priority, type) and `outside` `true`,
  without a further request; `neighbours: false` leaves them out. At most 2,000 nodes.
- `versions` and `events`: rows in the form annotation queries read (`time`, `timeEnd`, `text`,
  `tags`), then `name` or `key` and `link` (the address in Jira). `versions` lists the versions
  of `project` (a key) dated within the range, `versions` `released` (default) or `all`; `events`
  the JQL's issues. `mapping` says how a row becomes an annotation and is filled from the
  template where it names nothing: `time` (versions `releaseDate` or `startDate`, default
  `releaseDate`; events a date or time field, default `created`), `end` (default none for
  versions, `resolutiondate` for events; an empty string makes a point), `openUntilNow` (events,
  default on: an open span runs until now), `text` (a template with `{field}`, default
  `{name}: {description}` and `{key} {summary}`; `{project}` for versions) and `tags` (words or
  `{field}`, a list field gives one tag per value; default `release`, `{project}` and
  `{labels}`, `{priority}`). At most `limit` rows (default 200). A date without a time is a
  `date` column: a point at midnight in the dashboard's time zone.

`$__timeFilter(field)` puts in `(field >= "from" AND field < "to")`, `$__from` and `$__to` the
range's ends, as JQL dates (`yyyy-MM-dd HH:mm`) in the account's time zone. `$name` and
`${name}` put in a variable as a quoted, escaped JQL string, a list as strings separated by
commas (for `in (...)`); inside a string a variable takes one value, escaped. Nothing is put in
raw. Kalzit calls only a fixed list of reading endpoints (search and approximate count, fields,
projects, versions, boards, sprints, worklogs, the account and the server's details); the
search is a `POST` that reads. When Jira answers `429`, Kalzit waits `Retry-After` within the
query's time and tries again. The schema is `jira`: the fields (`id`, `name`, `type`, `items`,
`custom`), the boards (`id`, `name`, `type`) and the projects (`key`, `name`, at most 500).

### Zabbix: `{"key": "...", "host": "..."}` or `{"itemid": "..."}`

The history of items through Zabbix's JSON-RPC API (`POST <url>/api_jsonrpc.php`). Kalzit calls
only the reading methods `apiinfo.version` (the connection test, sent without the token, followed
by one `item.get` with it), `item.get` and `history.get`; any other method is refused in the
server before a request is sent (`zabbix.method_refused`), and the query form has no method field.
A redirect is never followed (`zabbix.redirect_refused`).

The query names its items by `key` (the item key exactly as in Zabbix, with an optional `host`,
the technical host name; without it every host with that key) or by `itemid`; one of the two.
`history` (0 float, 1 character, 2 log, 3 unsigned, 4 text) overrides the item's own type;
binary items (type 5) are skipped with a notice. `latest: true` reads only the newest value of
each item, whatever the time range (`history.get` sorted by `clock`, newest first, limit 1);
otherwise `history.get` reads the time range in Unix seconds, at most the row limit. At most 100
items are read (`zabbix.items_capped`).

The frame has a `time` field (`clock` plus `ns`, in milliseconds) and one field per item, named by
the item, with `host`, `key`, `itemid` and the item's `unit` as `labels`. Numeric items are
`number` fields (unsigned values beyond 2^53 make the field `int64` text); the other types are
`string` fields. The row limit counts points: rows times items. The executed query lists the
`item.get` and `history.get` requests (without the token).

Variables: `$name` and `${name}` in `key`, `host` and `itemid`. A field that is one variable alone
may take a list (several keys or item IDs); inside other text a variable takes one value
(`zabbix.variable_list`), and `host` takes one name (`zabbix.host_list`). A `$` that starts no name
(`$1` in a key) stays as written. The schema is `metrics`: the item keys the token may read, for
completion. This is the light first step of the full Zabbix source (M11: problems, events, hosts
and maps), which adds its read methods to the same client.

### The trace shape

Trace kinds (Tempo, Jaeger) answer a trace in its own shape, `{"shape": "trace", "trace":
TraceSet}`, never as a frame or a graph (docs/guide/traces.md). Spans carry the fields of
OpenTelemetry:

```json
{ "shape": "trace", "trace": {
  "spans": [{ "traceId": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "00f067aa0ba902b7",
              "parentSpanId": "a000000000000001", "service": "cart", "operation": "redis GET",
              "kind": "client", "start": 1800000000010000, "duration": 50000.5,
              "status": "error", "statusMessage": "redis down",
              "attributes": { "db.system": "redis" }, "resource": { "host.name": "web-1" },
              "scope": { "name": "io.opentelemetry.redis", "version": "2.1" },
              "events": [{ "time": 1800000000050000, "name": "exception", "attributes": {} }],
              "links": [{ "traceId": "...", "spanId": "...", "attributes": {} }] }],
  "truncated": { "limit": 10000, "reason": "trace.span_limit" },
  "notices": [...], "executedQuery": "trace 4bf9..." } }
```

- Ids are lower-case hex (Tempo's base64 ids are converted). `start` and event `time` are Unix
  microseconds, `duration` microseconds (fractions keep nanoseconds). `status` is `unset`, `ok`
  or `error`; `kind` is `unspecified`, `internal`, `server`, `client`, `producer` or `consumer`.
  `parentSpanId`, `statusMessage`, `scope` and an empty `resource` are left out; `events` and
  `links` are always there.
- Attribute values keep their JSON types; integers beyond 2^53 are text.
- Spans are ordered by trace id, then start. A trace keeps at most 10,000 spans: a larger one
  keeps exactly 10,000, first its roots (spans without a parent in the trace), then its error
  spans, then the earliest others, and the set is marked cut (`truncated` with `trace.span_limit`,
  a notice with `limit`, the number of `traces` cut and the spans `kept` of them). The response
  size limit cuts too (`trace.size_limit`). A span id shared by two spans of one trace gets `#2`,
  `#3`, ... on the later ones (`trace.span_id_duplicate`).

Only trace steps read a trace (`steps.trace_needs_projection` for any other step on it;
`steps.not_trace` for these on something else). They run with the query like graph steps
(`QueryItem::steps`, `ranIn: "server"`), and the steps after them read what they made:

- Trace to trace: `{"type": "filterSpans", "frame": "A", "services": [...], "operations": [...],
  "status": "error", "kinds": ["server"], "minDurationMs": 50, "maxDurationMs": 2000,
  "attribute": {"key", "op", "value"}}` keeps the spans that pass every given condition (lists 0
  to 50 entries; `attribute` as a graph property filter, on span attributes, else resource
  attributes). `{"type": "criticalPath", "frame": "A"}` keeps per trace the spans on its critical
  path: from the earliest root, going back from its end, the child that ended last before the time
  reached, then its own critical path; the time moves to that child's start. A trace without a
  root (a cycle, spans naming themselves as parent) starts at its earliest span (`trace.no_root`).
- Trace to table: `{"type": "spanTable", "frame": "A", "attributes": ["http.status_code"]}`, one
  row per span: `traceId`, `spanId`, `parentSpanId`, `service`, `operation`, `start` (time, ms),
  `duration` (number, unit `ms`), `status`, `statusMessage`, `kind`, `attributes`, `resource`,
  `events`, `links` (JSON), then one field per key of `attributes` (0 to 50, each once; span
  attributes before resource attributes, typed by their values; a key equal to a fixed field is
  named `attributes.<key>`). `{"type": "traceTable", "frame": "A"}`, one row per trace:
  `traceId`, `rootService`, `rootOperation`, `start`, `duration` (ms), `spans`, `errors`,
  `services`. Both keep the trace's notices and are cut when the trace was.
- Trace to graph: `{"type": "serviceMap", "frame": "A", "confirmLarge": false}`, computed on the
  server: one node per service (label `Service`, id and `name` the service, `spans`, `errors`) and
  one edge `CALLS` per pair of services where a span's parent is in the result and in another
  service (id `<from> -> <to>`, `calls`, `errors`, `durationTotalMs`, `durationMeanMs`,
  `durationMaxMs` of the called spans), ordered by name. Above 100,000 spans it answers
  `steps.trace_graph_large` unless `confirmLarge` is true. `{"type": "spanTree", "frame": "A"}`:
  one node per span (label `Span`, id `<traceId>:<spanId>`, `traceId`, `spanId`, `service`,
  `operation`, `kind`, `status`, `start` in ms, `durationMs`) and an edge `CHILD` from each parent
  in the result to its child (a span id shared by two spans of a trace is told apart as `<id>#2`).
  The span tree asks for `confirmLarge` above 100,000 spans too. Graph steps may follow both.

The plugin protocol (version 1) carries no trace yet: a plugin cannot answer one, and a built-in
trace kind describes only its `frame` shape there (`plugin.shape_not_in_protocol`). Alert rules
reduce a trace only after a table step (`spanTable`, `traceTable`; docs/api/alerting.md). Exports
write a trace as OTLP JSON (`{"resourceSpans": [...]}`: one resource per service and resource
attributes, one scope list per scope, hex ids, nanosecond times as text).

### MongoDB: a pipeline or `find`

```json
{ "collection": "bestellungen",
  "pipeline": "[{\"$match\": {\"land\": \"${land}\", \"$__timeFilter\": \"ts\"}}, {\"$sort\": {\"ts\": -1}}]" }
{ "collection": "bestellungen", "filter": "{\"status\": \"bezahlt\"}", "projection": "{\"betrag\": 1}",
  "sort": "{\"ts\": -1}", "skip": 0, "limit": 100 }
```

- `collection` is a collection (or view) of the source's `database`, not `system.*`.
- `pipeline`, `filter`, `projection` and `sort` are **text** holding MongoDB Extended JSON
  (canonical or relaxed: `{"$oid": "..."}`, `{"$date": "2025-01-01T00:00:00Z"}`,
  `{"$numberDecimal": "1.5"}`, ...). Text keeps the key order, which `$sort` and exact
  sub-document matches depend on; a JSON object instead of text is `query.invalid_form`.
- A query is either `pipeline` (an array of stages) or the `find` fields; both together is
  `mongodb.pipeline_and_find`. Empty `filter` text means all documents. Other fields are refused.
- Only `aggregate` and `find` are ever sent for a query; there is no form for other commands.

Read-only check (on the BSON as sent, after binding; `query_rejected`):

- Every stage, also inside `$lookup` and `$unionWith` pipelines and `$facet`, must be one of
  `$addFields`, `$bucket`, `$bucketAuto`, `$count`, `$densify`, `$facet`, `$fill`, `$geoNear`,
  `$graphLookup`, `$group`, `$limit`, `$lookup`, `$match`, `$project`, `$redact`, `$replaceRoot`,
  `$replaceWith`, `$sample`, `$search`, `$searchMeta`, `$set`, `$setWindowFields`, `$skip`,
  `$sort`, `$sortByCount`, `$unionWith`, `$unset`, `$unwind`, `$vectorSearch` (names as written,
  case-sensitive). `$out` and `$merge` are `mongodb.write_stage`; anything else (`$currentOp`,
  `$collStats`, `$documents`, stages of future versions) is `mongodb.stage_not_allowed`.
- `$where`, `$function`, `$accumulator`, `$out` and `$merge` are refused as keys at any depth, in
  any letter case (`$expr` with `$function` included); JavaScript code values (`{"$code": ...}`)
  are refused.
- An operator key with invisible characters (zero-width, soft hyphen, controls, spaces,
  direction marks, tags), a full-width or small dollar sign, full-width letters or any non-ASCII
  letter is `mongodb.key_obfuscated`. Field names without a leading dollar are data and may hold
  any character.
- `$lookup` takes only `from`, `localField`, `foreignField`, `as`, `let` and `pipeline`;
  `$unionWith` only `coll` and `pipeline` (or a collection name); `$graphLookup` only `from`,
  `startWith`, `connectFromField`, `connectToField`, `as`, `maxDepth`, `depthField` and
  `restrictSearchWithMatch`. Any other argument (`db`, say) is `mongodb.stage_invalid`.
- The source's `database` may not be `admin`, `local` or `config` (`mongodb.database_reserved`).
- `$lookup.from`, `$graphLookup.from` and `$unionWith` name collections of the same database as
  text; another database (`{"db": ..., "coll": ...}`) or `system.*` is refused.
- The real boundary is the login: Kalzit checks it with `connectionStatus` (`showPrivileges`)
  whenever it builds a client (every 10 minutes at the latest), on "Test connection" and when the
  source is saved. With a login, the server must report it and its privileges (otherwise
  `mongodb.privileges_unknown`). Every privilege must be one of those of the `read` and `readAnyDatabase`
  roles (`changeStream`, `collStats`, `dbHash`, `dbStats`, `find`, `killCursors`,
  `listCollections`, `listDatabases`, `listIndexes`, `listSearchIndexes`, and `planCacheRead` and
  `performRawDataOperations` (MongoDB 8.2) on the source's own database (any collection), as the
  `read` role grants them there; on other databases or cluster-wide they are refused);
  anything more, on any database, is `mongodb.login_not_read_only` (`action`, `resource`). A
  server where `hostInfo` succeeds although no such privilege was granted checks no rights at all
  and is refused with `mongodb.access_control_off`.

Macros and variables become typed BSON values, never text spliced into JSON:

| Write | Becomes |
|---|---|
| `{"$__timeFilter": "ts"}` (a key, in `$match` and filters) | `"ts": {"$gte": <from>, "$lte": <to>}` as dates |
| `"$__timeFrom"`, `"$__timeTo"` (a whole string) | the range's ends as dates |
| `"$__interval_ms"` | the interval in milliseconds (64-bit integer) |
| `"${name}"` (a whole string) | the variable's value: text, a number (64-bit integer or double), a boolean, or a list of them (an array) |

Arguments that must be constants stay plain values: `$graphLookup` `connectFromField`,
`connectToField`, `as`, `maxDepth`, `depthField`; `$bucket` `boundaries` and `default`;
`$bucketAuto` `buckets` and `granularity`; all of `$densify`; `sortBy` and `partitionByFields`
of `$setWindowFields` and `$fill`, and their output `window` and `method`.

In aggregation expressions (`$project`, `$group`, `$expr`, `$lookup.let`, ...) a variable's value
is wrapped in `{"$literal": ...}`, so a text such as `"$preis"` stays text instead of reading a
field; in `$match`, filters, `$sort`, `$limit` and the like it is the plain value. Objects as
values, variables in keys or inside longer text, unknown `$__` macros and `$__timeFilter` in an
expression are refused.

Limits: `maxTimeMS` is set to the query's time limit, so the server stops the query itself;
leaving the request also ends the cursor (`killCursors`). Kalzit appends `$skip` (when continuing)
and `$limit` (the document limit plus one) to a pipeline and sets `skip`/`limit` on a `find`.
At the document limit (`datasources.max_rows`, `maxRows`, the query's `limit`) or the response
size limit (`datasources.max_response_bytes`, the source's `maxResponseBytes`) the set is cut:
`truncated` is `{"limit": <documents returned>}`, a notice says why, and `nextCursor` continues it.
A `$sample` size above the document limit is lowered to it. In `find`, `limit: 0` means no
limit, as in MongoDB (the document limit still holds). Documents keep the field order the
database stored. A cursor belongs to its caller, query, time range and variables; with any
other it is `query.cursor_invalid`. A `limit` in a `find` query is the query's own: reaching it
is no cut.

### The documents shape

```json
{ "shape": "documents", "documents": {
  "documents": [{ "_id": { "$type": "objectId", "value": "65f0c1a2b3c4d5e6f7a8b9c0" }, "menge": 3,
                  "betrag": { "$type": "decimal", "value": "12.50" }, "ts": { "$type": "date", "value": "1800000000000" } }],
  "schema": [{ "path": "menge", "coverage": 1, "types": [{ "name": "int", "share": 1 }] }],
  "nextCursor": "MjAwOmFiY2Q", "truncated": { "limit": 200, "reason": "documents.limit" },
  "notices": [{ "severity": "warning", "code": "documents.limit", "params": { "limit": "200" }, "text": "..." }],
  "executedQuery": "bestellungen.aggregate([...])" } }
```

Values JSON has no type for keep their BSON type as `{"$type", "value"}`:

| BSON | JSON |
|---|---|
| string, boolean, null, Int32, finite double | as is |
| array, embedded document | array, object (nested values follow the same rules) |
| Int64 | `{"$type": "int64", "value": "9007199254740993"}` |
| Decimal128 | `{"$type": "decimal", "value": "12.50"}` |
| ObjectId | `{"$type": "objectId", "value": "<24 hex digits>"}` |
| Date | `{"$type": "date", "value": "<Unix milliseconds>"}` (text, so dates outside JavaScript's range stay exact) |
| NaN, Infinity | `{"$type": "double", "value": "NaN"}`, `"Infinity"`, `"-Infinity"` |
| Binary, UUID subtype (4) | `{"$type": "uuid", "value": "0199f0a0-..."}` |
| Binary, other subtypes | `{"$type": "binary", "value": null}`, with one `documents.binary_hidden` notice per path (at most 20) |
| Timestamp | `{"$type": "timestamp", "value": "<seconds>:<increment>"}` |
| regular expression | `{"$type": "regex", "value": "/pattern/options"}` |
| JavaScript (with or without scope), symbol | `{"$type": "javascript", "value": "..."}`, `{"$type": "symbol", ...}` |
| MinKey, MaxKey, undefined | `{"$type": "minKey", "value": ""}`, `maxKey`, `undefined` |
| DBPointer | `{"$type": "dbPointer", "value": null}` |

A stored document with its own `$type` key is wrapped as `{"$type": "document", "value": {...}}`,
so it cannot be mistaken for a typed value.

Every document source (MongoDB, Elasticsearch and OpenSearch hits, JSON and NDJSON files, HTTP
JSON) answers this shape. Documents come in the order the source answered. The row limit counts
documents and the response size limit their size: the first document that does not fit ends the
set, `truncated.limit` is the number of documents kept, and `truncated.reason` and a notice say
which limit cut it (`documents.limit` with `limit`, or `documents.size_limit`). A search whose
`size` was lowered to the row limit (or 10,000) and whose total counts more hits than it answered
is cut the same way (`documents.limit`). `executedQuery` is the query as sent
(MongoDB, Elasticsearch).

**Load more.** `nextCursor` is set where the source can continue a set that was cut: MongoDB,
Elasticsearch and OpenSearch hits, and JSON array and NDJSON files. `cursor` on a query (and
`cursors` on the panel route) answers the next page, which has its own `truncated` and
`nextCursor`. A cut that kept no document has no `nextCursor`. The cursor is opaque: it is
sealed with the server's key over the organization, the user, the data source and the query it
continues (query, graph steps, `timeRange` and variables), so it continues only the same query
for the same caller. Any other, changed or made-up cursor is `query_rejected` with reason
`query.cursor_invalid`, before the source is asked. The cursor also carries the time range the
first page ran with (the query cache may round a range that ends now), and every later page
reads that same window from the source itself, past the query cache. A cursor never widens what the caller may
run: on the panel route it continues a stored query of a dashboard the caller may read, and
with `cursors` only the targets they name run. Elasticsearch and OpenSearch page with `from`
inside the query's own `size` and `from`, up to the 10,000 window; a query with
`search_after` pages itself and gets no `nextCursor`, nor does one with `track_total_hits:
false` (no total tells that hits were left out). Files page by document count: a later page
reads past the documents before it. Other kinds ignore `cursor`.

`schema` is sampled from the first 1,000 documents of the result, the same way for every source:
every field path (`a.b`, array elements as `items[]`, fields of documents in arrays as
`items[].preis`; a document that is not an object as `$`; at most 2,000 paths, 32 levels and the
first 100 elements of each array; a key longer than 256 characters is cut there and ends in
`...`, a path longer than 4 KiB is left out with everything below it, and once the paths add up
to 256 KiB no new ones are listed) in the order it first appears, `coverage` (share of documents
with the path, 0 to 1; a path counts once per document however often it occurs in its arrays)
and `types` (the share of the documents with the path where it has that type, most common first;
a path with several types in one document counts for each, so shares may add up to more than 1).
MongoDB names types by their alias, as `$type` queries do (`double`, `string`, `object`, `array`,
`binData`, `objectId`, `bool`, `date`, `null`, `regex`, `javascript`, `int`, `long`, `decimal`,
`timestamp`, ...); the JSON sources by the JSON type (`string`, `number`, `bool`, `null`,
`object`, `array`). The schema counts against the response size limit like the documents: the
paths that no longer fit are left out, with the notice `documents.schema_cut`.

`distributable: true` (omitted when false) says the source computes field distributions over the
whole result (MongoDB, see below). For the other document sources the UI counts the documents it
has loaded and says so.

## Streamed graph queries: `POST /orgs/{orgId}/query/stream`

The same request as `POST /orgs/{orgId}/query` (free queries, `datasources:query` on every
source), and `POST /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/query/stream` for a
panel's stored queries (read on the dashboard, as for the panel route). The answer is
`application/x-ndjson`: one JSON object per line, written while the sources read. The request
stays open until the last line; closing it cancels the read.

Graph sources read up to the held-result limits instead of `maxNodes` (10,000) here:
`graph.hold_max_nodes` (100,000) and `graph.hold_max_edges` (500,000) by default, up to 1,000,000
and 5,000,000 when a server admin raises them; a source's own `maxNodes` and `maxEdges` only
lower them. Only graphs read past the row limit: a table or documents from the same sources keep
`datasources.max_rows` and the usual response size limit. A graph pattern's `limit` of matches
may go up to the same read limit here instead of `datasources.max_rows`. `POST /query` keeps its
limits.

Query `replaces=<resultId>` names a held result of the caller that the new read stands in for
(running a query again): its memory counts as free for the new read (the read may use it once
the rest is taken, at most its size, until it is released), and it goes first when the caller
holds too many. It is released once the new read holds a result or ends with `done`; a read that
fails or is stopped before either keeps it, so a view still showing it can work on. What a closed
free read kept is held beside it, and the client releases the one it no longer shows; for room
under `graph.hold_max_per_person` the caller's other results go first, and only when there are
none does the caller hold one more for that while. Another
person's id is left alone.

On a panel's stream, `share=<token>` (1 to 100 characters; the UI sends its page and the
dashboard's run, which a refresh changes) lets panels of one dashboard share a read: when the
same person asks with the same token for a panel with the same stored queries, query options,
dashboard version and request, they get the held results of the first panel's read instead of a
read of their own. A panel that asks while that read runs follows its `progress` lines and then
gets its result; when the read ends with something not held (a small or failed answer, a cancel),
the panel reads itself. A shared result stays readable through any of the panels that showed it,
with the read right on the dashboard.

Lines, each with `type` and the `refId` of its query:

| `type` | fields | meaning |
|---|---|---|
| `start` | `resultId`, `limits` (`nodes`, `edges`) | a graph query begins; a large answer is held under this id |
| `progress` | `nodes`, `edges`, `ms` | read so far, at most four times a second; left out when the client reads too slowly |
| `summary` | `partial`, `levels`, `groups`, `bundles`, `totals`, `complete` | the groups of the result (as from `/summary`); `partial` while it is still read (by label only) |
| `nodes`, `edges` | `items` | the graph of a small answer, in pieces of 2,000 nodes and 5,000 edges |
| `paths`, `suggested` | `items` | as in the graph shape, also for a held answer |
| `notice` | the notice | as in the graph shape |
| `held` | `resultId`, `expiresInS` | the answer is held on the server instead of sent |
| `end` | `nodes`, `edges`, `ms`, `complete`, `schema`, `held`, `truncated`, `steps`, `cache`, `elapsedMs`, `resultId` (held) | the query is done |
| `result` | `outcome` | a query that answers no graph: the outcome as in `POST /query` |
| `error` | `error` | the query failed (as in `POST /query`) or the whole request was refused (no `refId`) |
| `done` | | the last line |

An answer with more than 5,000 nodes or 20,000 edges is held: its nodes and edges stay on the
server, the stream ends with its groups. A free query without steps that ends early (the request
closed, the time limit) keeps what was read: `complete` is false and a `graph.incomplete` notice
says so; a panel's queries and queries with steps keep nothing, since their steps run on complete
answers only. A client that stops reading does not hold up the read: progress lines are left out,
and a line that waits 30 seconds ends the run like a closed request. Held
results live only in the memory of the server that read them, never on disk, and are released
15 minutes after the last access (`graph.hold_idle_minutes`). A person holds at most 3
(`graph.hold_max_per_person`; another one releases the oldest), one result at most 512 MB
(`graph.hold_max_result_bytes`, reading stops like at the node limit) and all of a server at
most 2 GB (`graph.hold_max_server_bytes`, held results and the reads of streams together; when
full, the request answers `503 busy` with `graph.hold_busy`, and nothing older is released for
it; public links hold at most a quarter of it together, beyond that their large answers answer
`graph.hold_busy` too). Organizations may only lower these values; a source's own `maxNodes`, `maxEdges` and
`maxRows` still lower them. Streams neither use nor fill the query cache.

## Held graph results: `/orgs/{orgId}/graph/results/{resultId}`

Only the person who read a result reaches it, in the organization they read it in; any other id
answers `404` with `graph.result_gone` (`cause` `gone`). Every request checks again the right it
was read with (`datasources:query` on every source, or read on the dashboard and the panel still
in it); without it the result is released and the answer is `404` with `cause` `rights`. An id
another Kalzit server holds answers `cause` `elsewhere`: run the query again here. Nothing here
asks a data source.

- `GET` the state: `id`, `nodes`, `edges`, `bytes`, `complete`, `readAt`, `readMs`,
  `expiresInS`, `schema`, `truncated`, `notices`, `mayWorkOut` (whether the caller may have
  community and component levels worked out, see below). Every request moves the expiry.
- `DELETE` releases it (`204`).
- `POST …/summary` `{"levels", "filters", "expand"}`: the groups. `levels` (at most 3, default
  `[{"by": "label"}]`) are `{"by": "label"}`, `{"by": "property", "key", "label", "unit"}`,
  `{"by": "community", "algorithm", "label"}` (`algorithm` `louvain`, the default, or `leiden`)
  or `{"by": "component", "label"}` (weakly connected components); the first level applies to
  every node (no `label`), later ones may name the label they divide. Communities and components
  are numbered by size (`c=1` the largest community, `k=1` the largest component; the 12 largest
  plus one group of the rest). They are worked out the first time a request needs them, on the
  nodes the level applies to and the edges between them, and kept with the result: communities in
  the source's library where it has one (the step `communities`, read-only, as in the step
  catalog), otherwise and for components in Kalzit with the step's own code, under the limits of
  graph steps (`steps.algorithm_too_large`, `steps.algorithm_memory`, `steps.timeout`). The answer's
  `places` say per such level where it ran: `level`, `ranIn` (`database` or `server`), `reason`
  (`algorithm.*`, why not in the library) and `communities`. These levels need what the step
  needs: on a panel's result `datasources:query` on its source, otherwise `403` with
  `graph.level_forbidden`, also for levels already worked out.
  Numbers divide into 5 classes, dates (`unit` `year`, `quarter` or `month`) into periods, text
  into its 12 most frequent values plus one group of the rest; text with mostly distinct values
  is refused (`graph.property_unsuitable`). `expand` lists group ids to show divided by the next
  level (at most 500). Answer: `levels`, `groups` (`id`, `parent`, `depth`, `kind` `label`,
  `value`, `range`, `period`, `community`, `component`, `other` or `none`, `caption`, `key`,
  `min`, `max`, `values`, `nodes`, `innerEdges`, `hasNext`, `matched`), `bundles` (`from`, `to`,
  `edges`, `types`, `matched`: the edges between two shown groups per direction), `totals`
  (with filters also `matchedNodes`, `matchedEdges`, `allNodes`, `allEdges`), `complete`,
  `places`. Groups come largest first, the groups of the rest (`other`) and without a value
  (`none`) after the named ones of their level. Group ids are paths such as
  `g:Kunde/land=DE` with `%`, `/`, `=` and `~` percent-encoded (`~none` and `~other` name the
  groups without a value and of the rest).
- `filters` take the organization's limits (`graph.max_filters`, `graph.max_filter_values`;
  `graph.filter_invalid` beyond them) and run over the whole result within the query timeout
  (`504 query_timeout` with `steps.timeout`).
- `POST …/open` `{"levels", "filters", "group", "ids", "maxNodes", "maxEdges", "partial"}`: the
  nodes of a group (or the whole result without `group`) or of up to 1,000 `ids`, with the edges
  among them, as NDJSON lines `nodes`, `edges` and `end` (`nodes`, `nodesOf`, `edges`,
  `edgesOf`, `missing`, and with dimming filters `fadedNodes` and `fadedEdges`: the ids sent that
  do not match). More than `maxNodes` (default and at most 20,000) answer `409 conflict`
  with `graph.draw_budget` (`nodes`, `max`, `next`); with `partial` the best connected nodes that
  fit are sent instead. Edges beyond `maxEdges` (default and at most 100,000) are left out;
  `edgesOf` says how many there are. The UI sends the places and edges still free on its canvas
  (on phones at most 5,000 nodes and 25,000 edges). With `"between": ["<group>", "<group>"]`
  (two other groups, without `group` and `ids`, else `422` with `graph.level_invalid`) the answer
  has no nodes, only the edges between the two groups' nodes in both directions within
  `maxEdges`: the canvas draws them between two open groups, as bundled arcs from 2,000 on.
  `filters` apply to them as to an opened group: hiding ones leave edges out, dimming ones name
  the edges that do not match in `fadedEdges`.
- `POST …/search` `{"levels", "filters", "text", "limit"}`: nodes whose label or a property
  value contains `text` (ignoring case), at most `limit` (default 50, at most 200); each hit with its `path` of group
  ids. Answer `hits`, `total`. Only nodes that match the filters are found, whether they hide or
  dim.
- `POST …/rows` `{"table", "levels", "filters", "expand", "group", "between", "text", "keys",
  "ids", "sort", "offset", "limit"}`: one page (default 50, at most 200 rows; `next` is the offset
  of the following page) of a table of the result (board Graph087, frame 14). `table` `groups`:
  the groups as a tree, the top level and below each group in `expand` its next level; each row is
  a group as in `/summary` with `share` (of the row above, or of all nodes at the top),
  `outerEdges` (an edge between two groups counts at both) and `expanded`; plus `nodes` in all.
  `nodes`: `node`, `path`, `degree`, within one `group`, with `text` in the label or a value,
  found by `keys` (`label`, `key`, `value`: a node of that label whose key property has the
  value; at most 1,000) or by `ids` (at most 1,000). `edges`: `edge`, `fromPath`, `toPath`,
  with an end in `group` or from the first to the second group of `between`, and `ends`, the
  end nodes of the page. `bundles`: the bundles as `/summary` draws them with `expand`.
  `sort` is `{"by", "desc"}` with `by` `degree`, `label`, `group`, `id` (nodes), `type`,
  `from`, `to` (edges) or `p:<key>` for a property; values that are missing sort last. An
  unknown `group` answers `422` with `graph.group_unknown`, other invalid fields
  `graph.rows_invalid`. Hiding `filters` leave their nodes and those nodes' edges out of every
  table. Answer `table`, `rows`, `total`, `next`.
- `POST …/distribution` `{"target", "property"}`: the numbers of the filter bar and the time bar
  on the whole result. Without `property` the catalog: `catalog` lists every filterable property
  per node label and edge type (`target`, `property`, `kind` `number`, `text` or `time`,
  `inScope`, `withValue`, `min`, `max`, `distinct`; at most 500), then `@label`, `@degree` and
  `@type`. With `property` (and `target`, default all nodes): `kind`, `inScope`, `withValue`,
  `bins` (`from`, `to`, `count`; at most 24 equal steps) for numbers and times, or `values`
  (`value`, `count`; the 200 most frequent) and `distinct` for text. Both scan the whole result
  within the query timeout and stop when the request goes away (`504` with `steps.timeout`, `422`
  with `steps.cancelled` on `property`).
- `POST …/export` `{"format", "language", "levels", "filters", "expand", "nodes", "title"}`
  (needs `data:export`): the result as a file, made on the server from what it holds, with the
  export limits, slots and audit entry of every export (`data.exported`, without ids or values).
  `format` `graphml`, `json`, `csvNodes` or `csvEdges` writes the whole result, or with `nodes`
  (at most 50,000 ids, else `422` with `export.too_many_nodes`) only those nodes and the edges
  between them ("Nur Gezeichnetes"); groups never stand in it as nodes. `csvGroups` and
  `csvBundles` write the groups or bundles of the view (`levels`, `filters`, `expand`) as a
  table. A result whose read ended early says
  "Incomplete" in a GraphML file's header. A public link's result is never exported.

`filters` are the panel's graph filters (`docs/api/dashboards.md`), node and edge filters alike;
lifetimes (`until`) and values read as times (`format`) are worked out only in the browser and
refused here (`graph.filter_unsupported` with the filter's id). Hiding filters leave out what
does not match; dimming ones keep it and count what matches (`matched`).

Public links: `POST /public/dashboards/{token}/panels/{panelId}/query/stream` streams a graph
panel; a large answer is held once per link and panel for every visitor until the dashboard, the
variables or the range change, and `GET /public/dashboards/{token}/graph/results/{resultId}` with
`/summary`, `/open`, `/search` and `/rows` work on it under the link's checks; once the
dashboard, the panel or the variables changed it is released (`404`). Visitors group by label or
by the levels saved with the panel (`groupLevels`; other `levels` answer `403`) and keep the
panel's stored filters (`options.filters`, checked when the
panel was saved): filters a visitor sends are ignored (D2). Dimming filters on a lifetime or a
value read as a time are left aside, as the canvas does; a hiding set with one answers `422
graph.filter_unsupported` for that panel, since leaving it out would show what the panel hides.
The stream and `GET .../graph/results/{resultId}` keep to the same filters: the overview's groups,
the `end` line's and the status's node and edge counts and the schema count and name only what a
hiding set leaves (a label or edge type that is all hidden is not named), and paths and
suggested edges are not sent then; with a hiding set the result cannot take, the stream sends an
`error` line with `graph.filter_unsupported` instead of the overview, the `end` line counts
nothing, and the status answers `422`. When the work on a hiding set fails (the visitors' lane
stays busy past the public wait, or the work itself fails), the stream fails closed in the same
way: an `error` line (such as `sharing.busy`), no overview, and an `end` line that counts and names
nothing. With a hiding set the status leaves out `bytes` (the memory grows with what is hidden),
and the status and the stream keep of their notices only `graph.incomplete`, without params
(visitors get no source notices at all); after such an `error` line the stream sends no notices.
While a public stream reads it sends no `start`, `progress` or
`summary` lines, only a keep-alive `{"type": "progress"}` every 5 seconds: every other line comes
from the answer as visitors see it, without hidden queries.

## Field distribution: `POST /orgs/{orgId}/query/distribution`

How the values of one field path are spread over **all** documents of a query's result, computed
in the database, not over the page the UI loaded. Same rights as running the query:
`datasources:query` on the source (role or grant; a source the caller cannot query is
`404 not_found`). The query's checks, time limit (`maxTimeMS` and the request), concurrency slots
and target rules apply as for `POST /query`; the document limit does not, since nothing but the
counts is sent back.

```json
{ "datasourceId": "...", "query": { "collection": "bestellungen", "pipeline": "[...]" },
  "timeRange": { "from": 1700000000000, "to": 1800000000000 }, "intervalMs": 60000,
  "variables": { "land": "AT" }, "path": ["items", null, "preis.netto"], "top": 10, "bins": 20 }
```

- `path` is the field path as its keys, as stored: a key may hold dots, a leading `$`, umlauts or
  emoji, and is never read as a dotted path or an operator. `null` means "every element of the
  array here", as `[]` in a schema path: `items[].preis.netto` with the key `preis.netto` is
  `["items", null, "preis.netto"]`. 1 to 64 steps, at most 4 KiB of keys.
- `top` (1 to 100, default 10) most common values, `bins` (1 to 100, default 20) histogram bins.

Answer `FieldDistribution`:

```json
{ "total": 1200, "documents": 1180, "missing": 20, "values": 3400, "nulls": 12,
  "distinct": 57, "distinctCapped": false,
  "types": [{ "name": "int", "count": 3300 }, { "name": "null", "count": 12 }, { "name": "string", "count": 88 }],
  "top": [{ "value": 2, "count": 940 }, { "value": { "$type": "int64", "value": "9007199254740993" }, "count": 3 }],
  "scale": "number", "min": 1, "max": { "$type": "int64", "value": "9007199254740993" },
  "bins": [{ "from": 1, "to": 450359962737050.6, "count": 3390 }] }
```

- `total` documents in the result, `documents` with the path, `missing` without it.
- `values` counts every value at the path, array elements one by one; objects and arrays are no
  values (their fields and elements have paths) but appear in `types`. `nulls` counts `null`
  values. `types` uses the schema's type names, most common first.
- `distinct` is counted up to 100,000; `distinctCapped` says there are more.
- `top` values are typed as in documents, so a value can be filtered by as it came; values that
  no longer fit the response size limit end the list. A text longer than 256 characters is
  counted by its first 256 (texts that begin alike count together) and answered cut, with
  `truncated: true`, so it cannot be filtered by; binary data, which is never shown, counts as
  one entry. `min` and `max` of texts are compared in full and answered cut to 256 characters
  with an ellipsis. This keeps the answer far below MongoDB's 16 MB document limit.
- `scale` follows the most common kind of value: `number` (`double`, `int`, `long`, `decimal`;
  `NaN` and infinities left out) or `date` (bins in Unix milliseconds); without either, `min` and
  `max` are of the texts and there are no bins. `bins` are equal-width from the smallest to the
  largest value; a single value is one bin.
- Kinds that cannot compute it in the source answer `422 query_rejected` with
  `distribution.unsupported` (the UI then counts the documents it has loaded and labels the
  numbers that way).

**MongoDB** appends reading stages to the query's own (a `find` becomes `$match`, `$sort`, `$skip`,
`$limit` and `$project` first): a `$project` that gathers the values per document with `$getField`
(MongoDB 5.0 or later), an `$unwind`, and a `$facet` that counts types, top and distinct values
and the ranges in one pass; the histogram is a second aggregation over the same query with a
`$group` by bin, since equal-width bins need the range first. As two reads of the query, the bins
may differ slightly from the counts and the range when the data changes in between (a value
outside the first range is not binned). Both aggregations set `allowDiskUse`, so grouping a path
with many distinct values spills to disk instead of failing at the 100 MB a stage may hold in
memory. The appended stages pass the same read-only check as a query's
(`mongodb.stage_not_allowed` and the others).

**In the UI** an answer is kept per question (query, variables, field, result set and time
window as asked, a relative window by its length): an automatic refresh or loading more
documents reuses it, a refresh asks the database again once it is five minutes old (the panel
shows the age, "As of 3 min ago"), and the Refresh button or running the query again asks at once.
A request is never sent twice at once, and a change of field cancels the one on its way.

### Panel: `POST /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/distribution`

The same for a stored target of a panel (`refId`), for whoever may read the dashboard, with the
rules of the panel route below for variables and dashboards the caller cannot read. A panel that
links a library panel or a saved analysis answers for the linked queries. Body
`PanelDistributionRequest`: `refId`, `timeRange`, optional `intervalMs`, `variables`, `path`,
`top`, `bins`. An unknown panel or `refId`, and a hidden target that no analysis step reads (the
panel route does not run it either), is `404 not_found`.

A saved analysis has its own: `POST /orgs/{orgId}/analyses/{analysisId}/distribution`, with the
rights of its query route (docs/api/analyses.md).

## A dashboard's stored queries

Both routes run only what the dashboard's current version stores; the request adds the time
range, limits and variable values.

**Who may run them.** Reading the dashboard (`dashboards:read` on it, through the role, a folder
or a dashboard grant) is what authorizes its stored queries. The caller needs no data source
permission: viewers have none and still see their dashboards. This is safe because saving a
dashboard requires `datasources:query` on every data source its new or changed queries use, so
only sources an authorized editor placed there are reached, and only with the stored queries. A
data source must exist in the organization and not be in the trash (otherwise that target answers
`not_found`).

The consequence: the right to query a source is checked when a query is saved, not when it runs.
An editor who later loses access to a source leaves working dashboards behind; to stop such a
query, remove it from the dashboard (or move the dashboard where fewer people may read it).
Saving checks only queries that are new or changed against the stored version, so someone who may
edit a dashboard can rename or rearrange it without rights on its sources. Any change to a
variable definition (type, `current`, `options`, query) counts as a change of every stored query,
since variables shape what the queries read; a new or changed query
on a source the saver may not query answers `403 forbidden` naming the source, and an id that
names no data source of the organization `422 validation` (`field: model`).

A dashboard the
caller cannot read (another organization, a restricted folder without a grant, unknown or in the
trash) answers `404 not_found`, and so do unknown panels and variables.

**Variables.** `variables` may only name variables the dashboard defines; at most 100, names of
letters, digits and `_`, all values together at most 64 KiB (these limits also hold for
`POST /query`). `timeRange` and `intervalMs` (1 ms to one year) as for free queries. Per type:

- `constant`: the value is the dashboard's (`current`, or `current.value`); sending one is refused.
- `custom`: the value, or each value of a list, must be one of the variable's `options` (a list of
  values or of `{"value": ..., "label": ...}` objects).
- `query`, `textbox`, `interval`: free values. They are bound as parameters in SQL and escaped into
  quoted strings in PromQL. Inside a PromQL regex matcher (`=~`, `!~`) a free value is also
  regex-escaped, so it matches literally (`.+` matches the text `.+`); constant and custom values
  are kept as written there, so a dashboard may offer a pattern such as `.*`. In free queries every
  variable value is regex-escaped in regex matchers.
- Only `constant` and `custom` variables may be used as identifiers (`${x:identifier}`), since only
  their values are checked against the dashboard's own list; any other variable used that way
  answers `query_rejected` for that target. Identifiers must also be in the source's schema.
- `switch`: the value must be its `onValue` or `offValue`; both are the dashboard's own, so they
  count as checked (identifiers, patterns).
- `datasource`: the value is the id of a data source of the variable's `datasourceKind`. Panel
  targets with `datasourceId` `$name` run on it. Unpicked, or picked as the saved default
  (`current`), they run on the default, which reading the dashboard authorizes like any stored
  query (saving checked `datasources:query` on it). Any other source needs the caller's own
  `datasources:query` on it (role or grant), must be of the variable's kind, not in the trash,
  and pass the variable's `regex` on its name: otherwise `403 forbidden`
  (`variables.datasource_forbidden`, also for unknown ids) or `422 validation`
  (`variables.datasource_kind`), and nothing runs. Share links, snapshots and reports check a
  pick against their creator's rights in the same way, when they are made and when they run; a
  public link or snapshot keeps the sources its values pick, and a creator who may no longer
  query one of them suspends it. A public link and a report are also suspended when a picked
  source went to the trash, changed its kind or no longer passes the variable's regex
  (`reports.creator_no_source` for reports). An internal snapshot and a report carry results of
  a picked source to the people they reach; they run with their creator's rights, as an export
  does. `$__all` is no value of a data source variable (`variables.value_type`).
  Saving needs `datasources:query` on every data source variable's default, also while no
  target uses the variable. Public pages and public snapshots show no value for a data source
  variable and, for ad hoc filters, only their number. Only panel targets take `$name`; query
  variables, annotations, ad hoc variables, library panels and saved analyses name a source.
- `adhoc`: the value is a list of `{ "key": ..., "operator": ..., "value": ... }` ("Ad hoc
  filters" below); without one, the saved `current` applies. Viewers may set them: they only
  narrow the stored queries of the variable's `datasourceId`.
- Graph sources take the same values: Cypher as Bolt parameters (a dynamic label or type only
  from `constant` and `custom` variables), GSQL as typed REST++ parameters of the declared
  parameters. So a click on a MongoDB document that sets `$customerId` reaches a Cypher panel as
  `$customerId`, never as text in its query.

Breaking a rule answers `422 validation` with `field: variables`. The same rules hold for
Prometheus label matchers.

### Ad hoc filters

A query item (free or stored) may carry `filters`: at most 20 of `{ "key", "operator", "value" }`
with `operator` one of `=`, `!=`, `=~`, `!~`, `<`, `>`, a key of 1 to 200 characters without
control characters and a value of at most 1,000 characters (`query.filters_invalid`). A
dashboard's ad hoc variables give their filters to every target whose (resolved) source is the
variable's `datasourceId`, and only to those. The source builds them into the query itself; a
kind that cannot answers `query.filters_unsupported` instead of running unfiltered.

- Prometheus and Loki: every selector gets the filters as label matchers (`key="value"`). In
  PromQL that is every vector selector, with or without braces; function and aggregation names,
  keywords, label lists after `by`, `without`, `on`, `ignoring`, `group_left` and `group_right`,
  durations, numbers, strings and comments stay as they are. In LogQL it is every stream
  selector. Keys must be label names (`query.filter_key`), values are escaped into a
  double-quoted string, `<` and `>` are refused (`query.filter_operator`), and a query without
  any selector answers `query.filter_no_selector`, and a selector with a `#` comment inside its
  braces `query.filter_comment`, and a selector whose matchers are joined with `or` (Prometheus 3)
  `query.filter_or`. The query as sent shows in `executedQuery`.
- Elasticsearch and OpenSearch: each filter is a clause of the search's `bool` query next to the
  query itself: `=` a `match_phrase` (`!=` under `must_not`), `=~` a `regexp` with `flags: NONE`, only its plain operators (`!~` under
  `must_not`), `<` and `>` a `range`. A Lucene query stays one `query_string` clause, so its
  default `OR` cannot reach past the filters. Keys with `*` or `?` are refused.
- SQL kinds (PostgreSQL, MySQL/MariaDB, SQLite, SQL Server, ClickHouse, Oracle, BigQuery,
  Snowflake, Databricks): only where the query writes `$__filter`, which becomes
  `(key = ? AND ...)`, or `1=1` without filters. Keys must be tables or columns of the source's
  schema (`sql.filter_key`) and are quoted for the engine, values are bound as what the column
  holds by its type in the schema: a whole number, a number, true or false, a date or time
  (RFC 3339, `2026-01-01 10:00:00` or `2026-01-01`, UTC), else text; a value that is no such
  value answers `sql.filter_value`. A name whose columns differ in type across tables, and
  every SQLite column (its types are only affinities), take the value as typed: a number where
  it is one, else text. `!=` is written `<>`. `=~` and `!~` are refused
  (`sql.filter_operator`). A typed query without `$__filter` answers `sql.filter_missing` while
  the dashboard has filters for its source.

Filters are part of the query cache key and of a `cursor`'s binding. A target on a data source
variable whose pick is another source than the one the filters belong to runs without them, and
its answer carries the notice `query.filters_not_applied` (also in live updates and exported files; a report says so at the panel, an AI summary is told and its `meta` has `filtersNotApplied`). Field distributions of a target with
filters answer `query.filters_unsupported`. AI summaries and the AI chat refuse a query whose
filter names a field excluded from AI (`ai.query_names_excluded_field`), as they refuse a query
that names one.

### Panel: `POST /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/query`

Body `PanelQueryRequest`: `timeRange`, optional `intervalMs`, `maxDataPoints`, `limit` (rows per
target), `cursors` (per `refId`, for document results, M2) and `variables`. Answer `QueryResponse`
with one outcome per stored target of the panel (empty `results` for a panel without targets);
with `cursors`, only the targets they name run, each continuing its set.
Per-target errors are as for free queries, including `query_rejected` for a stored statement that
is not a single read-only `SELECT`.
A data source's own error text (`message`, `reason`, `params`) reaches only callers with
`datasources:read` or `datasources:query` on that source (role or grant); everyone else gets the
same `code` with the message `the query failed`, no reason, and a `requestId` under which the
server log keeps the original. Kalzit's own refusals of what the caller sent stay as they are,
never with `datasource_error`: reasons `<kind>.cursor…` (any reason whose part after the kind
starts with `cursor`), `<kind>.filter_…` and `<kind>.variable_…`, and `distribution.…`. Withheld
like a source's words, as they tell something of the source: `<kind>.filter_key` and
`<kind>.filter_value` (whether a column exists and what type it has: ad hoc filter keys are typed
freely, viewers are offered no keys from the schema), `gsql.variable_text`,
`sql.variable_name_invalid`, `mongodb.variable_name_invalid`, `redis.variable_name_invalid` and
`sql.variable_format_unknown` (they repeat parts of the stored query).

The same rule holds wherever reading a dashboard or saved analysis runs its stored queries: a
whole-request `variables.all_options_failed` (on the variable's source), `POST
/analyses/{analysisId}/query`, the options of a query variable (below, on the variable's source)
and the preview of one that fills in another variable's "All", annotation queries, field
distributions of stored queries (panel and analysis), the choices of a template parameter, live
panel subscriptions (docs/api/live.md), the panel export, snapshot creation (a failed "All"), and
AI summaries and the chat's panel tool (docs/api/ai.md). Report runs keep the code and the log id
only, never the source's text, since their recipients, run history and failure mail need no
rights on the source.

### Variable options: `POST /orgs/{orgId}/dashboards/{dashboardId}/variables/{name}/options`

Body `VariableOptionsRequest`: `{ "timeRange": {...}, "variables": {...} }` (no other fields). The
variable's own name in `variables` is refused (`422 validation`, `field: variables`); a variable
that is not of type `query` or `datasource` is `422 validation`.

A `datasource` variable lists the sources of its `datasourceKind` that the caller may query
(role or grant) and whose names its `regex` matches, by name, plus its saved default wherever it
stands; `value` is the id, `label` the name (for the default, the id again when the caller may
neither read nor query that source), `unmatched` counts names the regex left out.
Trashed sources are left out. The preview route lists the same for a variable being edited,
except that its `current` is listed only when the caller may query it.

```json
{ "options": [{ "value": "AT", "label": "Österreich" }], "truncated": false }
```

- `value` is the first field of the result, `label` the second field or the value again.
- A `graph` or `documents` result keeps its shape and gives options only through the variable's
  `valuesFrom`, the explicit projection stored with it (`valuesFrom` is only for query
  variables):

  ```json
  { "name": "customerId", "type": "query", "datasourceId": "...",
    "query": { "cypher": "MATCH (c:Customer) RETURN c" },
    "valuesFrom": { "from": "nodes", "label": "Customer", "value": "customerId", "text": "name" } }
  ```

  `from` is `nodes`, `edges` or `documents`. For nodes and edges, `label` keeps only nodes with
  that label or edges of that type (empty: all), `value` is the property whose value is the
  option (empty: the element id) and `text` the property whose value labels it (empty: the
  value). For documents, `value` is a required dotted field path (`customer.id`, `items.0.sku`;
  a list gives one option per entry) and `text` a path for the label; `label` is refused. Typed
  values (`int64`, object ids, dates) give their text; elements without the property are
  skipped. Without `valuesFrom` such a result answers `variables.not_a_frame`, and so does a
  `valuesFrom` that names another shape than the result's, or a frame with `valuesFrom`.
  `truncated` is also true when the graph or document set was cut, or more documents follow.
- Options are distinct by value, in the query's order; empty values are skipped. `int64` stays its
  decimal text, `time` becomes ISO 8601 in UTC (`2025-01-01T10:00:00.000Z`), numbers and booleans
  their JSON text.
- At most 10,000 options; `truncated` is true when that limit or the query's row limit cut the list.
  The query reads at most 10,000 rows, nodes or documents, not 10,000 distinct values: many
  records with the same value give fewer options. Make the values distinct in the query
  (`RETURN DISTINCT`, a `$group` stage) when a source has more records than that.
- A failing query answers with its code: `422 query_rejected` or `datasource_target_blocked`,
  `504 query_timeout`, `502 datasource_error`, `404 not_found` (data source gone).
- After the options are read from the result, the variable's own options apply, in this order
  (docs/api/dashboard-features.md):
  - `regex` keeps the options whose value matches (`/pattern/flags` with the flags `i`, `m`, `s`,
    or the bare pattern). The named groups `text` and `value` take the shown name and the value
    apart; with neither, a single unnamed group is both; without groups the option stays as it
    is. Extracted values stay distinct. `unmatched` counts the values left out (absent when
    none). The engine runs in time linear in the text and has no lookaround or backreferences;
    a pattern may compile to at most 1 MiB.
  - `sort` orders by shown name (`alphabetical`, `caseInsensitive`, and their `Desc` forms, by
    code points or ignoring case) or by value as a number (`numerical`, `numericalDesc`; values
    that are no numbers follow in their order). Equal entries keep the query's order.
  - `staticOptions` follow, each unless the query gave its value already.

### Variable preview: `POST /orgs/{orgId}/query/variable-options`

The options a variable being edited would offer, for the settings page and an unsaved dashboard.
Body `VariablePreviewRequest`: `{ "variable": {...}, "timeRange": {...}, "variables": {...} }`.
`variable` is a variable as the dashboard model holds it, checked by the model's rules (`422
validation`, `field: variable`, reason `variables.invalid`), of type `query` (`variables.not_a_query`).
Its query runs as a free query: `datasources:query` on its source (role or grant), `404 not_found`
for a source the caller cannot see, `403 forbidden` without the right; `variables` are the other
variables' values, unchecked, as for a free query. Another variable at "All" (`$__all`) among them
is filled in from the saved dashboard that the optional `dashboardId` names, as the options route
does (the caller must be able to read it); one it cannot fill in is refused
(`variables.all_unresolved`), so the marker never reaches the query. The answer and its errors are those of the
options route above.

## Query cache

The server keeps answers of queries in memory for a while, so a dashboard that is opened or
refreshed again within that time does not ask the database again. It applies to free queries
(`POST /query`, Explore included), a panel's and a saved analysis's stored queries and the
options of query variables. Live updates, exports, annotations, field distributions, health and
schema never use it. AI calls that run queries use it with their AI data rules in the key.

- **Per person.** An answer is kept for the person who ran it: the key holds the organization,
  the user, the role, the permissions and, for AI calls, the AI data rules of the sources. Two
  people never share an entry, whatever their rights. Every request is authorized before the cache
  is asked, so a person who may no longer read a dashboard or query a source gets no answer from
  it either.
- **What is in the key**, besides who asks: the data source and its version (any change of it is
  another key), the kind and its result shapes, the query in a canonical form (key order does not
  matter), its graph steps and cursor, the time range, interval, `maxDataPoints`, the variable
  values and which of them may be identifiers, and the row limit.
- **Ranges that end now are rounded.** A range whose end is at most one TTL ago, or later, moves
  with every load ("last 6 hours"). Both its ends go down to a step: the query's interval, at
  least a second and at most the source's TTL. The query runs with that range, so loads within one
  step share the answer, and the newest data shown is at most one step old. A range further in the
  past is used as asked.
- **Only answers.** Errors, timeouts and answers whose graph steps failed are never kept.
- **No longer served** when the data source is changed, trashed or purged, when the server's
  target rules change, when rights or visibility in the organization change (grants, roles,
  members, teams, folders moved, restricted, trashed, restored, purged or given
  another owner, dashboards and analyses moved to another folder, trashed, restored, purged or
  given another owner, plugins blocked, organization settings, a source's AI access; a server
  administrator changing a user, disabling or removing a plugin ends all answers), and when the
  TTL ends. A folder's new name changes nothing. An answer read while such a change happened is
  not kept. Least recently used answers go first when memory runs short.
- **Hits cost like answers.** A hit waits for a query slot like any query and counts against the
  request's response memory (`datasources.max_response_bytes`) and the server's
  (`datasources.max_inflight_bytes`) with what it held when it was read from its source, at
  least twice its stored size. One that does not fit runs in its source instead and is cut there,
  as any answer is.
- **Settings.** Per data source `cacheEnabled` and `cacheTtlSecs` (see [Kinds](#kinds-get-orgsorgiddatasource-kinds)).
  Server-wide `datasources.cache_enabled` (default true; off, nothing is kept and what was kept is
  let go) and `datasources.cache_max_bytes` (default 256 MiB, 1 MiB to 64 GiB): the memory all
  answers may take together, counted as their serialized size plus 512 bytes each. One answer
  larger than a quarter of it is not kept, one organization's answers take at most half of it and
  one person's at most an eighth. Both apply at the next query.

Every query answer that the cache had a part in carries `cache`:

```json
{ "result": { "shape": "frame", "frame": { } }, "cache": { "status": "hit", "ageMs": 42000, "ttlMs": 60000 } }
```

`status` is `hit` (kept from an earlier run, `ageMs` old), `miss` (ran in the source and kept now)
or `refresh` (ran because the caller asked to refresh, kept now in place of the older one).
`ttlMs` is how long the answer is kept from when it ran; 0 means it was not kept (too large, or a
graph step failed). Answers of sources or servers without the cache, and errors, have no `cache`.

The routes that use the cache answer the header `X-Kalzit-Cache` for the whole request: `hit` when
every answer came from the cache, `refresh` when the caller asked to refresh, `miss` when at least
one ran in its source and is kept now, `off` when the cache had no part in it.

`refresh: true` in the body (free queries, panels, saved analyses) or `Cache-Control: no-cache`
(also `no-store`, or `Pragma: no-cache`; on every route that uses the cache) runs the queries in
their sources and keeps the new answers. The UI sends it for the Refresh button, not for opening a
dashboard, auto refresh or a new time range.

### Server administrators: `GET /admin/query-cache` and `DELETE /admin/query-cache`

`GET` answers how full the cache is and how often it answered since the server started:

```json
{ "enabled": true, "maxBytes": 268435456, "entries": 12, "bytes": 3400000, "hits": 30, "misses": 10 }
```

`DELETE` forgets every answer (`204`); it is audited as `query_cache.cleared` with the number of
entries. Hits are not audited.

## Export

A query result after its analysis steps (docs/api/settings-dashboards.md, "Analysis steps") as a
file, in the result's own shape: a frame as CSV, Excel or JSON, documents as NDJSON or JSON, a
graph as GraphML, JSON or two CSV lists (nodes, edges), a trace as OTLP JSON. The server runs the queries and the steps itself, so the file is made only after the same
checks as running them, plus `data:export` (editor and up by default; viewers do not have it). A
browser-side export would need the data in the browser first and could not be refused.

- `POST /orgs/{orgId}/export`, body `ExportRequest`: the fields of `QueryRequest` (`queries`,
  `timeRange`, `intervalMs`, `maxDataPoints`, `variables`), plus `steps` (default none),
  `format`, `language`, `frame` (the `refId` of the result to export after the steps, a frame,
  documents or a graph; when absent, the first result the format fits, frames before documents
  before graphs), `title` (the file name's base), `timeZone` and `weekStart` (below). Every data source
  needs `datasources:query` (role or grant); one the caller may not query refuses the whole
  export (`403` or `404`).
- `POST /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/export`, body
  `PanelExportRequest` (`timeRange`, `intervalMs`, `maxDataPoints`, `variables`, `format`,
  `language`, `frame`, `timeZone`, `weekStart`): the panel's stored queries and stored steps, with
  the rules of the panel query route (`dashboards:read` on the dashboard, variables checked
  against it). Named after the panel's title, or the dashboard's. A failing query's error keeps
  the source's own text only for callers who may read or query that source, as on the panel
  query route ("Panel" above).
- `timeZone` (an IANA name such as `Europe/Berlin`) and `weekStart` (`monday`, `sunday` or
  `saturday`) are the calendar calculated fields read times in, so the file shows what the panel
  shows: the UI sends the dashboard's zone and week start, else the viewer's. Absent: UTC and
  Monday. A zone the server does not know is refused (`export.time_zone_unknown`); the UI then
  asks again without it, so the file is made in UTC.

The answer is the file with `Content-Disposition: attachment; filename="..."` (letters, digits,
`-`, `_`) and `Cache-Control: no-store`. Every export writes the audit event `data.exported` with
the format, the time range, the frame, the result's `shape` and its size (`rows` of a frame,
`documents`, `nodes` and `edges` of a graph, or `spans` of a trace) and the panel or the data sources, never the data, once the whole file has been made and before its last chunk is sent (when the
entry cannot be written the download is broken off); an export refused inside the route writes
`data.export_refused` with the code and reason as well, and one whose download does not complete
(the client went away, took nothing for 60 s, or needed more than 15 minutes) writes
`data.export_aborted` with a `reason` (`export.client_gone`, `export.stalled`,
`export.download_too_long`, `export.audit_failed`), the `bytes` sent and the size `of` the file.
Once `data.exported` is written the file counts as made: a client that leaves at the last chunk
adds no `data.export_aborted` for the same export. A failing audit write is logged as an error.
An Excel export needs three times its estimate free (sheet, workbook and spool file).

Resources: a server makes at most 3 export files at once (`503 busy`, reason `export.busy`, for
more), and a user has one export at a time, from making the file to the last byte sent (`503 busy`,
reason `export.user_busy`). Each query has the query time limit
(`datasources.query_timeout_secs`, `504 query_timeout`, reason `query.timeout`) as when it runs in
Explore; that limit is the source's and ends with its answer. The steps and the encoder that make
the file from the answers have the export's own limit of 5 minutes (`503 busy`, reason
`export.too_slow`), so a source that answered in time does not lose its export because writing a
large file on a busy server takes longer than the query time limit. They also stop when the client
goes away. Neither limit covers the download.
An export needs free disk space: the file's estimate plus 1 GiB must be free in the data
directory's disk (`503 busy`, reason `export.disk_space`). The steps' bounds hold here as in
the browser (at most 5,000,000 cells per step and 67,108,864 UTF-16 units of made text per run),
and a file is at most 256 MiB (`export.too_large`).

The file is made first and sent afterwards, so memory holds the result frame and one chunk,
however large the file is. The encoder writes the file to a spool file in `export-tmp` inside the
data folder (CSV and JSON row by row, Excel in constant memory mode, so it has no cell limit)
and stops at the first byte past the size limit. Everything that goes wrong while the file is made
(queries, steps, the size limit, disk space) is an ordinary error answer, before anything is sent.
When the file is complete the server-wide slot is given back and a task of its own sends the file
from disk, 1 MiB at a time, ending with an error on the connection if it has to give up: when the
client goes away, takes no chunk for 60 s (`export.stalled`) or needs more than 15 minutes
(`export.download_too_long`). A client that reads slowly holds no server slot, only its own
user's. The spool file is removed when the sending ends; the spool folder is emptied when the
server starts. An export's slot is given back when its work has stopped, also when the client
went away. The statement as sent to the database
(`meta.executedQuery`) is not in the file.

- `csv`: RFC 4180, UTF-8 with a byte order mark (so Excel reads it as UTF-8), CRLF line ends.
  `language` `de` separates with `;` and writes a decimal comma, `en` uses `,` and a decimal
  point. Numbers keep every digit (`1e+21` from 10^21 on), `int64` its digits, times ISO 8601 in
  UTC (a fraction of a millisecond cut), booleans `true`/`false`, `json` compact JSON. Text that
  starts with `=`, `+`, `-`, `@` (also full-width, and after leading spaces, line breaks or
  invisible characters), tab or carriage return gets a leading `'`, field names and `int64` cells
  that are not plain digits too, so a spreadsheet never runs it as a formula (DDE included).
- `xlsx`: one sheet, bold frozen header row, typed cells: numbers, booleans and times (UTC, shown
  as `yyyy-mm-dd hh:mm:ss.000`). `int64` beyond 2^53 and times before 1900-03-01 are text; text is
  cut at Excel's 32,767 UTF-16 units, never inside a character; at most 1,048,575 rows and 16,384
  columns. The sheet is named after the table, never Excel's reserved "History". Written with
  `rust_xlsxwriter` (maintained, no default features, writes cells and never formulas).
- `json`: the result envelope of the frame, `{"shape": "frame", "frame": {...}}`.

Documents (results no projection turned into a frame):

- `ndjson` (`application/x-ndjson`): one document per line, LF line ends, each document in the
  key order the database stored and with its values as the query answered them (typed values
  such as `{"$date": ...}` stay as they are). A line break between the tokens of a document from
  a plugin becomes a space, so every line is one document.
- `json`: the result envelope, `{"shape": "documents", "documents": {"documents": [...],
  "schema": [...], "truncated"?: {...}, "notices": [...]}}`, without the statement as sent
  (`executedQuery`) and the cursor of the next page.

Graphs (results no graph step turned into a frame):

- `graphml` (`application/graphml+xml`): GraphML 1.0 as Gephi, yEd, Cytoscape and NetworkX read
  it, one directed `<graph>`. A node's labels are the key `labels` named `kalzit:labels`
  (`:Person:Customer`, as Neo4j writes them), an edge's type the key `type` named `kalzit:type`,
  so neither shares its name with a property called `labels` or `type`. Every property key is declared once for nodes
  (`n0`, `n1`, ...) and once for edges (`e0`, ...), in name order, with the narrowest type that
  holds all its values: `boolean`, `long`, `double` (integers and decimals mixed), else `string`;
  lists and objects are compact JSON text, `null` values are left out. Text is XML-escaped;
  characters XML 1.0 cannot hold (control characters other than tab and line breaks) become
  U+FFFD. GraphML has no paths: their nodes and edges are in the file, the JSON file keeps them.
- `json`: the result envelope, `{"shape": "graph", "graph": {...}}`, with nodes, edges, paths,
  schema and notices.
- `csvNodes` and `csvEdges` (`text/csv`): the graph's two lists as the table CSV file is written
  (byte order mark, CRLF, `language` decides separator and decimal mark, formula defusing).
  Nodes: the columns `id` and `labels` (`:Person:Customer`), then one column per property; edges:
  `id`, `type`, `source`, `target`, then one column per property. Property columns are in name
  order and are the same for every row; a row without the property leaves the cell empty. A
  property called like one of the file's own columns gets the header `property:<name>`. Typed
  values are flattened: numbers, booleans and times as in the table CSV, lists and objects as
  compact JSON text. The header is always the first line; a result cut at a limit is reported by
  the panel and by the JSON file's `truncated`, not inside the CSV.
- `graph` (`GraphExportScope`, graph results only; ignored for other shapes): `nodes` limits the
  file to the nodes with these ids, the edges between them and the paths that stay whole (absent:
  the whole result), `positions` (`{id: [x, y]}`) is where the nodes are drawn, written into
  GraphML as `kalzit:x` and `kalzit:y`, as drawn (nodes inside a cluster have none). At most 50,000
  ids (`422 validation`, reason `export.scope_too_large`, param `max`, `field: graph`); more
  positions than that are left out and the file is made without them. The audit
  entry says only that a part was exported, never which nodes. Both routes take `graph`.

All graph formats except pictures need `data:export`; the server refuses the request without it
(`403 forbidden`) whatever the client shows. Pictures of a graph (PNG, SVG, PDF) are made in the
browser from what the panel shows and have no route.

A format never converts one shape into another: `csv` or `xlsx` for documents or a graph, or
`ndjson`/`graphml` for a frame, answers `422 validation` with reason `export.format_unsupported`
(params `shape`, `format`, `field: format`). A table of documents is a projection step
(`toFrame`), a table of a graph a graph step that makes one (`countLabels`, `degree`, ...); the
same steps run in the browser, so the dialog offers the formats of the shape it shows. Steps that are not valid answer `422 validation` with reason
`steps.invalid` and `field: steps`; a step that fails answers its own reason with `field: steps`
and a message naming the step. A failing query answers its error as the variable options route
does: a file never holds less than was asked for.

## Reasons

Errors carry `error.reason` and `error.params` next to `error.code` and `error.message`; health
answers carry `reason` and `params`; notices carry `code` and `params`. Reasons are stable; the
UI translates them (`params` fill the text, for example `{name}`), and `message`/`text` is the
English fallback with the same content. `params` is omitted when empty, and its values are text.
`detail` params hold a database's or a library's own wording (English, untranslated), scrubbed of
secrets. Errors with the codes `not_found`, `forbidden` (unless listed), `internal`,
`unauthenticated` and `payload_too_large` carry no reason.

### Requests and data sources

| Reason | Params | When |
|---|---|---|
| `request.body_invalid` | `detail` | the JSON body is malformed, has unknown fields or wrong types |
| `request.query_invalid` | `detail` | the list's query string has unknown parameters |
| `request.limit` | `max` | `limit` outside 1 to `max` |
| `sign_in.address_locked` | | `429 rate_limited` at sign-in: the typed email's budget of failed sign-ins is used up, from whatever device (docs/api/access.md, Sign-in rate limits) |
| `request.trash` | | `trash` is not `true` or `false` |
| `request.cursor` | | `cursor` is not valid |
| `request.cross_origin_refused` | | a CORS preflight or request from an origin, with a method or a header the CORS settings do not allow (`403 cross_origin`; docs/api/settings-dashboards.md, "CORS") |
| `request.bulk_action` | | a bulk request's `action` is not `delete` or `restore` |
| `request.bulk_ids` | `max` | a bulk request names no source or more than `max` |
| `request.name_length` | `field`, `max` | the name is empty or longer than `max` characters |
| `request.name_control_characters` | `field` | the name contains control characters |
| `datasource.kind_unknown` | `kind` | no such data source kind |
| `datasource.kind_unavailable` | `kind` | the stored source's kind is not available on this server |
| `datasource.name_taken` | | another data source in use has this name (`409 conflict`) |
| `datasource.target_change_forbidden` | `field` | `403 forbidden`: changing a target field needs the admin level |
| `datasource.not_in_trash` | | `409 conflict`: only a source in the trash can be purged (also when it was restored while purging) |
| `datasource.purge_forbidden` | | `403 forbidden`: purging needs the org-wide write or an `admin` grant on the source |
| `datasource.install_forbidden` | | `403 forbidden`: installing, updating or removing Kalzit's TigerGraph algorithm queries needs the org-wide `datasources:write` or an `admin` grant on the source |
| `datasource.in_use` | `dashboards`, `libraryPanels`, `alertRules` | `409 conflict`: dashboards, library panels or alert rules still use the source, so it is not purged |
| `analysis.in_use` | `dashboards` | `409 conflict`: dashboards link the saved analysis (trashed ones count), so it is not trashed, purged, made team only or moved where a linking dashboard's readers may not see it, and a folder holding it is not trashed, purged, restricted or moved under another restricted folder while a dashboard outside links it; `dashboards` counts those the caller may read |
| `datasource.test_rate_limited` | `max` | `429 rate_limited`: more than `max` tests of unsaved settings per minute |
| `datasource.kind_changed` | | `422 validation` on `kind`: a stored source's kind cannot change |
| `datasource.test_forbidden` | | `403 forbidden`: testing settings of a new source needs the org-wide `datasources:write` |
| `datasource.expected_version_missing` | | `422 validation` on `expectedUpdatedAt`: a patch with `settings` or `secrets` must say which version it changes |

### Settings and secrets (`422 validation`, `field` set)

Every reason here has the param `field` (the setting's name, or `settings`/`secrets`).

| Reason | Params | When |
|---|---|---|
| `settings.not_object` | | `settings` is not an object |
| `settings.too_large` | | the settings are too large |
| `settings.unknown` | `name` | not a setting of this kind |
| `settings.secret_in_settings` | | a secret was sent in `settings` |
| `settings.expected_text` | | the value must be text |
| `settings.expected_number` | | the value must be a whole number of at least 0 |
| `settings.expected_bool` | | the value must be true or false |
| `settings.expected_option` | `options` (comma-separated) | the value must be one of `options` |
| `settings.control_characters` | | the value contains control characters |
| `settings.required` | | a required setting is missing |
| `settings.proxy_password_invalid` | `maxChars` | the outbound proxy password is longer than `maxChars` characters or has control characters |
| `settings.proxy_url_missing` | | a proxy password was sent while `network.proxy_url` is empty; the password belongs to the address |
| `settings.out_of_range` | `min`, `max` (when bounded) | `queryTimeoutSecs` 1 to 3600, `maxRows` at least 1, `cacheTtlSecs` 1 to 86,400 |
| `settings.network_profile_unsupported` | | `networkProfile` on a kind that connects with its own driver (PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Neo4j, Gremlin, SQLite, files); those always go out directly ([network.md](network.md)) |
| `settings.host_credentials` | | the host contains credentials |
| `settings.host_invalid` | | the host is not a host name or IP address |
| `settings.port_invalid` | | the port is outside 1 to 65535 |
| `settings.user_invalid` | | Redis: the user name contains spaces |
| `settings.service_name_invalid` | | Oracle: the service name holds other characters than letters, digits and `_ - . $ #` (a connect descriptor, say) |
| `settings.pem_invalid` | | `caCert` holds no PEM certificate |
| `settings.tls_pin_invalid` | | `tlsPinSha256` is not a SHA-256 in hex (64 digits) |
| `settings.tls_pin_unsupported` | | `tlsPinSha256` on a kind that checks certificates with its own driver |
| `settings.tls_skip_needs_tls` | | `tlsSkipVerify` or `trustServerCertificate` is on for a connection without TLS (`sslMode` `disable`, `tls` or `encrypt` off, an `http://` or `ws://` URL) |
| `settings.path_relative` | | the SQLite path is not absolute |
| `settings.url_invalid` | `detail` | the URL cannot be parsed |
| `settings.url_scheme` | | the URL is not `http://` or `https://` |
| `settings.url_credentials` | | the URL contains credentials |
| `settings.url_query` | | the URL contains a query or fragment (`http_json`: a fragment) |
| `settings.file_format_unknown` | | `file`: the format is `auto` and the file name has no known extension |
| `settings.header_name_invalid` | | `http_json`: `apiKeyHeader` is not a header name or is a reserved one |
| `settings.url_no_host` | | the URL has no host |
| `settings.name_invalid` | | TigerGraph: the graph, user or an approved query name has characters other than letters, digits and `_` (users also `-`, `.`, `@`) |
| `settings.install_user_same` | | TigerGraph: the install access (`installUser`) is the same user as the query access; it must be another one |
| `settings.project_invalid` | | BigQuery: the project ID has characters other than lower-case letters, digits, `-`, `.` and `:` |
| `settings.location_invalid` | | BigQuery: the location has characters other than letters, digits and `-` |
| `settings.dataset_invalid` | | BigQuery: the dataset has characters other than letters, digits and `_` |
| `settings.account_invalid` | | Snowflake: the account identifier has characters other than letters, digits, `-`, `_` and `.` |
| `settings.warehouse_id_invalid` | | Databricks: the warehouse ID has characters other than letters and digits |
| `bigquery.credential_config_invalid` | `detail` | BigQuery: `credentialConfig` is no workload identity federation configuration (`type: external_account`) |
| `bigquery.credential_source_unsupported` | | BigQuery: the configuration's credential source is not a file (URL, AWS and executable sources are not supported) |
| `settings.invalid` | `detail` | the settings do not fit the kind (other cases) |
| `mongodb.too_many_hosts` | `max` | more than `max` hosts |
| `mongodb.srv_host` | | with SRV, `hosts` is not exactly one host name without a port |
| `mongodb.database_invalid` | | not a MongoDB database name (with `/`, `\`, `.`, `"`, `$` or a space, or longer than 63) |
| `mongodb.database_reserved` | | `admin`, `local` or `config`, the server's own databases |
| `mongodb.ca_without_tls` | | `caCert` is set but TLS is off |
| `secrets.unknown` | `name` | not a secret of this kind |
| `secrets.too_long` | | the secret is too long |
| `secrets.resend_on_target_change` | `field`, `secret` | a target changed; send `secret` again or remove it |
| `jira.email_required` | | Jira Cloud: the email of the account is missing |
| `jira.tls_skip_cloud` | | Jira Cloud: `tlsSkipVerify` is on (the switch is for Data Center only) |
| `jira.max_issues_range` | `max` | Jira: `maxIssues` outside 1 to `max` |

### Targets (`datasource_target_blocked`, or `datasource_error` where noted)

| Reason | Params | When |
|---|---|---|
| `target.sqlite_path_refused` | | the SQLite file is outside the allowed directories, in Kalzit's data folder (except its `samples` directory), Kalzit's own database or one of its own files (configuration, TLS certificate and key, `$CREDENTIALS_DIRECTORY`), a hard link, missing, or a network path (one reason for all, so it does not tell whether a file exists) |
| `target.sqlite_path_relative` | | the SQLite path is not absolute |
| `target.url_credentials` | | an HTTP request or redirect URL contains a user name or password |
| `target.file_path_refused` | | the CSV or JSON file is outside `datasources.file_dirs`, in Kalzit's data folder, Kalzit's own database or one of its own files (configuration, TLS certificate and key, `$CREDENTIALS_DIRECTORY`), a hard link, missing, or a network path (one reason for all) |
| `target.file_path_relative` | | the file path is not absolute |
| `target.metadata_address` | `address` or `host` | a link-local or cloud metadata address (also when a name resolves to one) |
| `target.not_allowed` | `host` | the host is outside `datasources.allowed_targets` |
| `target.scheme_not_allowed` | `scheme` | a URL scheme other than http(s) |
| `target.own_database` | | the source is Kalzit's own database |
| `target.own_database_unverifiable` | | `datasource_error`: a PostgreSQL-compatible server where Kalzit cannot verify that it is not its own database |
| `target.unresolvable` | `host`, `detail` | `datasource_error`: the host name does not resolve |
| `target.unreachable` | `host`, `detail` | `datasource_error`: no address of the host accepts a connection (plugin connections; the built-in kinds answer `source.connect_*`) |
| `mongodb.srv_target` | | an SRV record names a target that is not a host |
| `mongodb.socket_member` | | the deployment names a Unix socket as a member |

### Queries (`query_rejected` unless noted)

| Reason | Params | When |
|---|---|---|
| `query.invalid_form` | `detail` | the query object does not fit the kind (`{"sql"}`, `{"expr", ...}`, `{"lucene"}` or `{"dsl"}`, `{}` for files, `{"path", "params", "documentsPath"}`) |
| `query.count` | `max` | `422 validation`: not 1 to `max` queries |
| `query.ref_id` | | `422 validation`: a `refId` is empty, longer than 64 characters or repeated |
| `query.range_out_of_bounds` | | `422 validation`: `timeRange` outside the years 1 to 9999 |
| `query.range_reversed` | | `422 validation`: `timeRange.from` after `timeRange.to` |
| `query.interval_out_of_range` | | `422 validation`: `intervalMs` outside 1 ms to one year |
| `query.time_out_of_range` | `time` | a bound time the database cannot hold |
| `query.write_refused` | `detail` | the database refused a write (read-only transaction) |
| `query.timeout` | `seconds` | `query_timeout`: the query ran past its time limit |
| `query.cursor_invalid` | | the `cursor` was not made by this server for this caller and query (see "Load more") |
| `query.statement_timeout` | | `datasource_error`: PostgreSQL cancelled it at its statement timeout |
| `query.stopped` | | `datasource_error`: SQLite stopped the statement |
| `sql.empty` | | the query is empty |
| `sql.multiple_statements` | | more than one statement |
| `sql.not_select` | | not a `SELECT`/`WITH` (also data-modifying `WITH`) |
| `sql.select_into` | | `SELECT ... INTO` |
| `sql.locking_clause` | | `FOR UPDATE`, `FOR SHARE` and similar |
| `sql.function_not_allowed` | `name` | a file, network, session or side-effect function |
| `sql.sequence` | | `NEXT VALUE FOR` (SQL Server) |
| `sql.table_hint` | `hint` | a SQL Server table hint other than `NOLOCK`/`READUNCOMMITTED` |
| `sql.legacy_table_hint` | `alias` | the old `t (HINT)` form |
| `sql.query_hint` | | `OPTION (...)` |
| `sql.executable_comment` | | MySQL `/*! ... */` |
| `sql.unicode_escape` | | PostgreSQL `U&"..."`, `U&'...'` |
| `sql.dash_comment_space` | | MySQL `--` followed by a non-ASCII space |
| `sql.placeholder` | | hand-written `$1`, `?`, `@P1`, `:name` |
| `sql.parse_error` | `detail` | the statement cannot be parsed for the check |
| `sql.unclosed_quote`, `sql.unclosed_bracket`, `sql.unclosed_comment`, `sql.unclosed_dollar_quote`, `sql.unclosed_variable`, `sql.unclosed_time_filter` | | an unclosed string, `[...]`, comment, `$tag$`, `${...}` or `$__timeFilter(` |
| `sql.macro_unknown` | `name` | an unknown `$__` macro |
| `sql.macro_arguments` | `name`, `usage` | a macro called with the wrong number of arguments or without `(...)`; `usage` shows how it is written |
| `sql.unclosed_macro` | `name` | a macro's `(` is not closed |
| `sql.macro_column` | `name` | a macro's column argument is not a column name |
| `sql.macro_interval` | `name`, `value` | a grouping macro's interval is not a duration such as `1h`, `$__interval` or a variable |
| `sql.macro_interval_variable` | `name`, `value` | the variable `name` used as a grouping interval holds no duration |
| `sql.macro_fill` | `name`, `value` | the fill of `$__timeGroup` is not `NULL`, `previous` or a number |
| `sql.time_filter_column` | | `$__timeFilter()` without a column |
| `sql.variable_name_invalid` | `name` | an invalid name in `${...}` |
| `sql.variable_format_unknown` | `format` | `${x:format}` other than `:identifier` |
| `sql.variable_missing` | `name` | a variable without a value |
| `sql.variable_type` | `name` | a variable that is not a string, number, boolean or list of them |
| `sql.identifier_variable_not_allowed` | `name` | `${x:identifier}` with a variable other than constant or custom (dashboard routes) |
| `sql.identifier_unknown` | `name` | an identifier value that is not a table or column of the source |
| `sql.identifier_needs_schema` | | identifier variables or ad hoc filters without the source's schema |
| `sql.filter_missing` | | the query has ad hoc filters but no `$__filter` |
| `sql.filter_key` | `key` | an ad hoc filter's key that is not a table or column of the source |
| `sql.filter_operator` | `operator` | an ad hoc filter with `=~` or `!~` on a SQL source |
| `query.filters_unsupported` | `kind` | ad hoc filters for a kind that cannot apply them |
| `query.filters_invalid` | `detail` | `422 validation` (`field: queries`): more than 20 filters, an empty or overlong key, an overlong value |
| `query.filter_key` | `key` | an ad hoc filter's key that is no label name (Prometheus, Loki) or field name (Elasticsearch: no wildcards) |
| `query.filter_operator` | `operator` | `<` or `>` on Prometheus or Loki labels |
| `query.filter_no_selector` | | a PromQL or LogQL query without a selector the filters could narrow |
| `query.unbalanced` | | unbalanced brackets in a PromQL or LogQL query with ad hoc filters |
| `query.filter_comment` | | a PromQL or LogQL selector with a `#` comment inside its braces, while ad hoc filters apply |
| `query.filter_or` | | a PromQL or LogQL selector whose matchers are joined with `or`, while ad hoc filters apply |
| `sql.filter_value` | `key`, `expected` | an ad hoc filter's value that is not what its column holds (a whole number, a number, true or false, a date or time) |
| `promql.unclosed_quote` | | an unclosed quote in PromQL |
| `promql.macro_unknown` | `name` | an unknown `$__` macro |
| `promql.variable_outside_string` | `name` | a variable outside a quoted label value |
| `promql.variable_missing` | `name` | a variable without a value |
| `promql.variable_type` | `name` | a variable that is not a string, number, boolean or list of them |
| `promql.backtick` | `name` | a value with a backtick inside a `raw` string |
| `sql.settings_clause` | | a `SETTINGS` clause (ClickHouse) |
| `sql.nul_character` | | the query contains a NUL character |
| `sql.identifier_backslash` | | ClickHouse, BigQuery, Databricks: a backslash inside a quoted name, which the engine would read as an escape |
| `sql.hash_comment` | | ClickHouse, Snowflake: `#` outside strings; write comments with `--` |
| `sql.dollar_in_name` | | ClickHouse, BigQuery, Snowflake, Databricks: `$` directly after a name character (`a$b`, Snowflake's `SYSTEM$...` functions) |
| `sql.dollar_quote` | | ClickHouse, BigQuery, Snowflake, Databricks: a `$` other than in `$name`, `${name}` and `$__` macros, such as here-doc and dollar-quoted strings (`$$...$$`, `$tag$...$tag$`) or Snowflake's `$1` |
| `sql.identifier_characters` | `name` | an identifier variable's value with a NUL; in ClickHouse with a backtick, double quote or backslash; in BigQuery with a backtick or backslash; in Databricks with a backslash |
| `sql.raw_string` | | BigQuery, Databricks: a raw string (`r'...'`) with a backslash, or a raw triple-quoted string |
| `sql.stage_reference` | | Snowflake: a stage (`@name`), which reads files |
| `sql.path_table` | `name` | Databricks: a table named by a file format and path (``parquet.`/data` ``), which reads files |
| `bigquery.not_select` | `type` | BigQuery's dry run reads the statement as `type` (such as `SCRIPT` or `INSERT`), not `SELECT` |
| `bigquery.bytes_limit` | `bytes`, `limit` (from the dry run), or `detail` (from BigQuery) | the query would read more bytes than the source's `maximumBytesBilled` |
| `sql.check_mismatch` | | ClickHouse: the checked statement and the statement to send do not match |
| `sql.database_link` | | Oracle: a database link (`table@link`) |
| `sql.quote_delimited_string` | | Oracle: a `q'...'` string |
| `graphite.empty` | | the target is empty |
| `graphite.variable_type` | `name` | a variable that is not text, a number, a boolean or a list of them |
| `graphite.macro_unknown` | `name` | an unknown `$__` macro |
| `graphite.variable_missing` | `name` | a variable without a value |
| `graphite.variable_characters` | `name` | outside quotes, a variable value with other characters than letters, digits and `_ - : . # @` |
| `graphite.unclosed_quote` | | an unclosed quote in the target |
| `graphite.variable_quote` | `name` | inside quotes, a variable value with a quote or backslash |
| `zabbix.no_item` | | neither an item key nor an item ID |
| `zabbix.item_ambiguous` | | both an item key and an item ID |
| `zabbix.itemid_invalid` | `value` | an item ID that is not a number |
| `zabbix.history_invalid` | `value` | a history type other than 0 to 4 |
| `zabbix.host_list` | | the host is a list |
| `zabbix.variable_list` | `name` | a variable holding a list inside other text |
| `zabbix.variable_missing` | `name` | a variable without a value |
| `zabbix.variable_type` | `name` | a variable that is not text, a number or a list of them |
| `zabbix.method_refused` | `method` | a Zabbix API method that is not one of the reading methods Kalzit calls |
| `zabbix.redirect_refused` | `path` | Zabbix answered with a redirect, which Kalzit does not follow |
| `redis.empty` | | the command is empty |
| `redis.unclosed_quote` | | an unclosed quote in the command |
| `redis.quote_inside_word` | | a quote inside a word or right after a closing quote |
| `redis.unclosed_variable` | | an unclosed `${...}` |
| `redis.variable_name_invalid` | `name` | an invalid name in `${...}` |
| `redis.variable_type` | `name` | a variable that is not text, a number or a boolean |
| `redis.macro_unknown` | `name` | an unknown `$__` macro |
| `redis.variable_missing` | `name` | a variable without a value |
| `redis.variable_list_in_argument` | `name` | a list variable inside a longer argument |
| `redis.variable_in_command` | | a variable or macro in the command's name |
| `redis.keys_refused` | | `KEYS` (use `SCAN`) |
| `redis.command_not_allowed` | `name` | a command that is not on the list of commands that read |
| `redis.argument_not_allowed` | `name` | an argument that keeps state on the server (`FT.AGGREGATE ... WITHCURSOR`) or walks a whole key (`MEMORY USAGE ... SAMPLES 0`) |
| `redis.count_out_of_range` | `name`, `max` | the count of `SRANDMEMBER`, `HRANDFIELD` or `ZRANDMEMBER` is negative or above the row limit |
| `flux.import_form` | | an import that is not `import "package"` (an alias, say) |
| `sql.format_clause` | | a `FORMAT` clause (ClickHouse) |
| `influxdb.query_form` | | not exactly one of `flux`, `influxql` and `sql` |
| `influxdb.language_unavailable` | `language` | the source's InfluxDB version does not answer this language |
| `influxdb.query_too_large` | `bytes` | the query text is over `bytes` |
| `influxdb.database_missing` | | an SQL query without a database in the settings |
| `influxdb.macro_unknown` | `name` | an unknown `$__` macro |
| `influxdb.variable_outside_string` | `name` | a variable outside a string or regular expression |
| `influxdb.variable_missing` | `name` | a variable without a value |
| `influxdb.variable_type` | `name` | a variable that is not a string, number, boolean or list of them |
| `influxdb.unclosed` | | an unclosed quote, regular expression or comment |
| `influxdb.endpoint_not_allowed` | `path` | a request (or redirect) to anything but the read endpoints |
| `flux.write_refused` | `name` | a call of `to()` or `wideTo()` |
| `flux.package_not_allowed` | `name` | an import of a package that writes or reaches other systems |
| `flux.remote_not_allowed` | `name` | the name or key `host` or `token`, which would query another server |
| `influxql.empty` | | the InfluxQL query is empty |
| `influxql.multiple_statements` | | more than one InfluxQL statement |
| `influxql.not_read` | | an InfluxQL statement other than `SELECT` and `SHOW` |
| `influxql.select_into` | | `SELECT ... INTO`, which writes |
| `loki.empty` | | the LogQL query is empty |
| `loki.endpoint_not_allowed` | `path` | a request (or redirect) to anything but the read endpoints |
| `tempo.empty` | | the TraceQL query is empty |
| `tempo.endpoint_not_allowed` | `path` | a request (or redirect) to anything but Tempo's read endpoints |
| `jaeger.endpoint_not_allowed` | `path` | a request (or redirect) to anything but Jaeger's query endpoints |
| `trace.id_invalid` | `id` | a trace id that is not 1 to 32 hex digits |
| `elasticsearch.query_form` | | both `lucene` and `dsl` |
| `elasticsearch.index_missing` | | neither the query nor the source names an index |
| `elasticsearch.index_invalid` | `index` | not an index name or pattern list (see above) |
| `elasticsearch.endpoint_not_allowed` | `path` | a request to anything but the read endpoints |
| `elasticsearch.query_too_large` | | the query text or body is over 256 KiB |
| `elasticsearch.dsl_not_object` | | `dsl` is not an object |
| `elasticsearch.dsl_key_not_allowed` | `key` | a top-level key of the body that is not allowed |
| `elasticsearch.dsl_too_deep` | | more than 64 levels of nesting |
| `elasticsearch.script_writes` | | a script uses `ctx` |
| `elasticsearch.stored_script` | | a stored script (`"id"`) |
| `elasticsearch.script_not_allowed` | `context` | `scripted_metric` or a `*_script` key |
| `elasticsearch.script_invalid` | `key` | a script with another key than `source`, `lang`, `params`, `options`, or without `source` |
| `elasticsearch.script_lang` | `lang` | a script language other than `painless` or `expression` |
| `elasticsearch.script_too_large` | | a script over 16 KiB |
| `elasticsearch.wrapper_invalid` | | a `wrapper` query that is not base64 of a JSON query |
| `elasticsearch.aggregation_invalid` | `name` (when known) | an aggregation that is not an object or has no type |
| `elasticsearch.aggregation_not_supported` | `name`, `type` | `top_hits` |
| `elasticsearch.sibling_buckets` | `names` | more than one bucket aggregation on one level |
| `elasticsearch.track_total_hits` | | `track_total_hits` is not true, false or a number |
| `elasticsearch.variable_missing` | `name` | a variable without a value |
| `elasticsearch.variable_type` | `name` | a variable that is not a string, number, boolean or list of them |
| `elasticsearch.variable_list_in_phrase` | `name` | a list variable inside a quoted Lucene phrase |
| `elasticsearch.macro_unknown` | `name` | an unknown `$__` macro |
| `http_json.path_invalid` | | a `path` that would leave the source's URL |
| `http_json.param_invalid` | `name` | a parameter that is not a text, number or boolean |
| `http_json.variable_missing` | `name` | a variable without a value |
| `mongodb.json_invalid` | `field`, `detail` | `pipeline`, `filter`, `projection` or `sort` is not valid Extended JSON |
| `mongodb.not_a_document` | `field` | `filter`, `projection` or `sort` is not a JSON object |
| `mongodb.pipeline_not_array` | | the pipeline (or a nested one) is not an array |
| `mongodb.pipeline_and_find` | | `pipeline` together with `find` fields |
| `mongodb.stage_invalid` | | a stage that is not an object with exactly one stage name |
| `mongodb.write_stage` | `stage` | `$out` or `$merge` |
| `mongodb.stage_not_allowed` | `stage` | a stage that is not on the reading list |
| `mongodb.operator_not_allowed` | `operator` | `$where`, `$function`, `$accumulator`, `$out` or `$merge` as a key, in any case |
| `mongodb.javascript` | | a JavaScript code value |
| `mongodb.key_obfuscated` | `key` | an operator key with hidden or look-alike characters |
| `mongodb.collection_invalid` | `name` | not a collection name, or a collection of another database |
| `mongodb.system_collection` | `name` | a `system.*` collection |
| `mongodb.macro_unknown` | `name` | an unknown `$__` macro |
| `mongodb.time_filter_field` | | `$__timeFilter` without a field name |
| `mongodb.time_filter_context` | | `$__timeFilter` inside an expression |
| `mongodb.time_filter_conflict` | `field` | the field is filtered twice |
| `mongodb.variable_name_invalid` | `name` | an invalid name in `${...}` |
| `mongodb.variable_missing` | `name` | a variable without a value |
| `mongodb.variable_type` | `name` | a variable that is not text, a number, a boolean or a list of them |
| `mongodb.variable_in_text` | | `${...}` inside longer text |
| `mongodb.variable_in_key` | | `${...}` in a key |
| `cypher.empty` | | the Cypher query is empty |
| `cypher.multiple_statements` | | more than one statement |
| `cypher.not_read_query` | `keyword` | the query does not start with a reading clause (`MATCH`, `WITH`, `RETURN`, ...) |
| `cypher.write_clause` | `clause` | `CREATE`, `MERGE`, `DELETE`, `DETACH`, `NODETACH`, `SET`, `REMOVE` or `INSERT` |
| `cypher.foreach` | | `FOREACH` |
| `cypher.load` | | `LOAD CSV` and other loaders |
| `cypher.use` | | `USE` of another database |
| `cypher.in_transactions` | | `CALL { } IN TRANSACTIONS` or `PERIODIC COMMIT` |
| `cypher.procedure_not_allowed` | `name` | `CALL` of a procedure that is not on the read list |
| `cypher.parse_error` | `name` (when there is one) | `CALL` without a procedure name or subquery, or a procedure name followed by anything but its arguments, a clause or the end (such as an invisible character) |
| `cypher.gds_anonymous_projection` | `key` | a GDS procedure given a projection (`key`) instead of the name of a projected graph |
| `cypher.gds_arguments` | | GDS algorithm arguments other than a graph name (text or `$parameter`) and an optional map literal |
| `cypher.gds_config_key` | `key` | a GDS setting that lifts GDS's limits: `sudo`, `concurrency`, `readConcurrency`, `writeConcurrency` |
| `graph.communities_size` | | a communities request with no nodes or more than 100,000 |
| `graph.communities_ids` | | a Memgraph communities request with node ids that are not numbers |
| `cypher.function_not_allowed` | `name` | a function that is neither a built-in nor on the list of allowed namespaced functions |
| `cypher.number_followed_by_letters` | | a number or `$0` parameter with letters glued to it (`1DELETE`, `LIMIT 1SET`) |
| `cypher.unclosed_quote`, `cypher.unclosed_comment`, `cypher.unclosed_backtick` | | an unclosed string, `/*` comment or backtick name |
| `cypher.macro_unknown` | `name` | an unknown `$__` macro |
| `cypher.variable_missing` | `name` | a parameter without a variable value |
| `cypher.variable_type` | `name` | a variable that is not a string, number, boolean or list of them |
| `cypher.variable_identifier` | `name` | a dynamic label, type or property key (`$(...)`, `$any(...)`, `$all(...)`, `n[$key]`) with a macro, or on a dashboard with a variable that is not `constant` or `custom` |
| `gsql.empty` | | the GSQL query is empty |
| `gsql.not_one_query` | | not exactly one `INTERPRET QUERY` (interpreted) or `CREATE QUERY` (installed text) |
| `gsql.parse_error` | `detail` | the query cannot be read for the check |
| `gsql.write` | `statement` | `INSERT`, `UPDATE` or `DELETE` |
| `gsql.attribute_assignment` | `target` | an assignment to an attribute |
| `gsql.file_output` | | `TO_CSV` or `FILE` |
| `gsql.statement_not_allowed` | `statement` | a schema, loading, user or administration statement |
| `gsql.function_not_allowed` | `name` | a function outside the built-ins Kalzit allows (also other queries) |
| `gsql.method_not_allowed` | `name` | a method outside the allowed ones (such as `setAttr`) |
| `gsql.other_graph` | `graph` | the query is for another graph |
| `gsql.graph_missing` | | an interpreted query without `FOR GRAPH` |
| `gsql.typedef_name` | `name` | a `TYPEDEF` named like a built-in, a query or a name used before it, or any `TYPEDEF` when the graph's query names cannot be read |
| `gsql.string_escape` | | `\"` inside a string |
| `gsql.unexpected_character` | `character` | a character outside ASCII, or `#`, outside strings and comments |
| `gsql.variable_text` | `name` | `$name` or `${name}` written into the GSQL code; declare a query parameter instead |
| `gsql.unclosed_quote`, `gsql.unclosed_comment` | | an unclosed string or comment |
| `tigergraph.query_name` | `name` | `installed` is not a query name |
| `tigergraph.query_text_unreadable` | `name` | the installed query's text cannot be read and the query is not approved |
| `tigergraph.query_writes` | `name` | the approved installed query changes data (`graphUpdate` in its info) |
| `tigergraph.query_info_unreadable` | `name` | TigerGraph 4.x: the approved installed query's info cannot be read or does not say whether it changes data (`graphUpdate`) or which parameters it takes, so it does not run |
| `tigergraph.param_type` | `name`, `type` | a parameter value does not fit its declared type |
| `tigergraph.param_unknown` | `name` | `params` names a parameter the query does not declare |
| `tigergraph.explore_node` | `node` | an explorer form names a vertex that is not of the form `Type:id` |
| `tigergraph.explore_type_unknown` | `type` | an explorer form names a vertex or edge type the graph's schema does not have |
| `tigergraph.explore_limit` | `max` | an explorer form's `limit` (1 to 200), `skip` (at most 10,000) or `ids` (1 to 1,000) is out of range |
| `tigergraph.explore_no_reverse_edge` | `types` | notice: these directed edge types have no reverse edge type, so the explorer cannot follow them against their direction |
| `tigergraph.explore_nodes_skipped` | `count` | notice: a `nodes` form named vertices whose type the schema no longer has (or no type); they are left out |
| `tigergraph.explore_nodes_missing` | `count` | notice: a `nodes` form named vertices the graph no longer holds; the others came back |
| `tigergraph.install_unsupported` | | Kalzit installs its algorithm queries on TigerGraph 4.x only |
| `tigergraph.install_credential_missing` | | the source has no install access: the switch `installAlgorithms` is off, or `installUser` or `installPassword` is missing |
| `tigergraph.install_user_unverifiable` | | the install access's privileges cannot be read or lack `CREATE_QUERY`; it is not used |
| `tigergraph.install_user_too_much` | `privileges` | the install access holds more than `READ_SCHEMA`, `READ_QUERY`, `CREATE_QUERY`, `DROP_QUERY`, `INSTALL_QUERY` and `READ_DATA`, a broad built-in role or superuser; it is not used |
| `tigergraph.install_busy` | | another install or removal of the source's algorithm queries is running; nothing ran, try again when it is done |
| `tigergraph.install_changed_query` | `name` | a query Kalzit installed was changed in the database; an install replaces it only with `replaceChanged` |
| `tigergraph.install_script_changed` | | the confirmed checksum is not the one of the GSQL Kalzit would run now; nothing ran; read the status again and confirm that |
| `tigergraph.install_name_taken` | `name` | the graph has a query of that name that Kalzit did not install; nothing was installed |
| `tigergraph.install_failed` | `detail` | TigerGraph did not install every query as shipped (its output in `detail`) |
| `arangodb.empty` | | the AQL query is empty |
| `arangodb.unclosed` | | an unclosed string, quoted name or comment |
| `arangodb.syntax` | `char` | a character outside ASCII, `;` or the like outside strings and comments, `@` without a name, or a syntax tree nested too deeply |
| `arangodb.write_refused` | `keyword` | `INSERT`, `UPDATE`, `REPLACE`, `REMOVE` or `UPSERT`, found by Kalzit's check or in ArangoDB's syntax tree |
| `arangodb.user_function` | `name` | a user-defined function (`ns::name()`) |
| `arangodb.function_refused` | `name` | `CALL` or `APPLY`, which call a function by a name given as a value |
| `arangodb.macro_unknown` | `name` | an `@__name` bind parameter that is no macro |
| `arangodb.variable_missing` | `name` | `@name` names no variable with a value |
| `arangodb.variable_identifier` | `name` | `@@name` (a collection) with a variable that may not be an identifier, or whose value is no collection name |
| `arangodb.redirect_refused` | `path` | ArangoDB answered a request with a redirect |
| `gremlin.empty` | | the traversal is empty |
| `gremlin.syntax` | `char` | the traversal cannot be read: an unclosed string or comment, a character outside strings, an unknown token or predicate, a wrong argument |
| `gremlin.lambda` | | a lambda (`{ ... }`) |
| `gremlin.not_a_traversal` | | the text does not start with `g.V()`, `g.E()` or `g.inject()` |
| `gremlin.not_one_traversal` | | more than one traversal |
| `gremlin.source_refused` | `step` | a source step such as `g.withSideEffect()` or `g.withStrategies()` |
| `gremlin.write_refused` | `step` | a step that changes the graph or reaches outside it (`addV`, `addE`, `property`, `drop`, `mergeV`, `mergeE`, `io`, `call`, `program`, `sideEffect`, `iterate`, `read`, `write`) |
| `gremlin.step_refused` | `step` | a step outside Kalzit's list of reading steps |
| `gremlin.token_refused` | `name` | a token class that only writing steps use (`Cardinality`, `Merge`, ...) |
| `gremlin.readonly_violation` | `detail` | Gremlin Server refused the traversal under `ReadOnlyStrategy` |
| `gremlin.macro_unknown` | `name` | a `__name` that is no macro |
| `gremlin.variable_missing` | `name` | a name in the traversal that names no variable with a value |
| `gremlin.variable_type` | `name` | a variable whose value is not a string, number, boolean or a list of them |
| `couchbase.empty` | | the statement is empty |
| `couchbase.unclosed` | | an unclosed string, quoted name or comment |
| `couchbase.syntax` | `char` | a character outside ASCII outside strings and comments |
| `couchbase.not_one_statement` | | more than one statement |
| `couchbase.not_a_select` | `keyword` | the statement is not a `SELECT` (also after `WITH`, in parentheses or after `EXPLAIN`) |
| `couchbase.write_refused` | `keyword` | a word that starts a writing, schema, rights or transaction statement |
| `couchbase.function_refused` | `name` | `CURL()`, which sends requests from the query service to other addresses |
| `couchbase.positional_parameter` | | `$1` or `?`; use named parameters |
| `couchbase.readonly_violation` | `detail` | the query service refused the statement in a read-only request (error 1000) |
| `couchbase.macro_unknown` | `name` | a `$__name` that is no macro |
| `couchbase.variable_missing` | `name` | `$name` names no variable with a value |
| `couchbase.redirect_refused` | `path` | the query service answered with a redirect |
| `jira.jql_too_long` | `max` | the JQL is longer than `max` characters |
| `jira.macro_unknown` | `name` | a `$__name` that is no JQL macro |
| `jira.macro_in_string` | | `$__timeFilter()` inside a JQL string |
| `jira.macro_field` | | `$__timeFilter()` without one field name |
| `jira.variable_missing` | `name` | `$name` names no variable with a value |
| `jira.variable_type` | `name` | a variable whose value is not text, a number or a list of them |
| `jira.variable_list` | `name` | a variable with a list inside a JQL string |
| `jira.unclosed_string` | | the JQL has a string that is not closed |
| `jira.limit_range` | `max` | `limit` outside 1 to `max` issues |
| `jira.field_invalid` | `field` | a field in `fields` is no field id |
| `jira.board_missing` | | sprints without `board` |
| `jira.project_missing` | | versions without `project` |
| `jira.mapping_field` | `field` | a mapping names something that is no field id, or a version time other than `releaseDate` or `startDate` |
| `jira.mapping_time` | `field` | the time or end of an `events` mapping is no date or time field |
| `jira.jql_invalid` | `detail` | Jira refused the JQL (`400`); `detail` is Jira's text |
| `jira.series_too_many` | `max`, `total` | a time series matches more than `max` issues |
| `jira.redirect_refused` | `path` | Jira answered with a redirect, which Kalzit does not follow |

### Graph patterns, schema and plans

| Reason | Params | When |
|---|---|---|
| `pattern.empty` | | `query_rejected` (running) or `422 validation` with `field: pattern` (compile): the pattern has no node |
| `pattern.too_large` | `nodes`, `edges`, `conditions`, `parameters` or `bytes` | more than the pattern limits allow (one of the params is set), or a text to read back longer than `bytes` |
| `pattern.limit_invalid` | `max` | `limit` not 1 to `max` |
| `pattern.name_invalid` | `what`, `name` | a node, edge or parameter name that is not letters, digits and `_` (or a keyword of Cypher or GSQL, or starts with `kz_`), or a label, type or property that is empty, too long or has control characters or backslashes |
| `pattern.duplicate_name` | `name` | two nodes, edges or parameters with one name, or a parameter named like a node or edge |
| `pattern.unknown_node` | `edge`, `node` | an edge names a node the pattern does not have |
| `pattern.hops_invalid` | `edge`, `max` | a path length outside 1 to `max` (`datasources.pattern_max_hops`), or the least after the most |
| `pattern.path_conditions` | `edge` | conditions on an edge that stands for a path |
| `pattern.value_missing` | `element`, `property` | the operator needs a value |
| `pattern.value_unexpected` | `element`, `property` | `isNull`, `isNotNull` or `inRange` with a value |
| `pattern.value_invalid` | `want`, `element` | a literal that is not text, a number, true or false, or for `in` not a list of texts or numbers of one kind |
| `pattern.too_many_values` | `max`, `name` | a list with more than `max` values (`datasources.pattern_max_values`); also `422 validation` on `variables` |
| `pattern.parameter_undeclared` | `name` | a condition or `ids` uses a parameter not in `parameters` |
| `pattern.parameter_type` | `name`, `type` or `element` | a parameter's value does not fit its type (`422 validation`, `field: variables`, when a template runs), or a list parameter stands where one value belongs (and the other way round), or Memgraph ids that are not whole numbers |
| `pattern.parameter_missing` | `name` | the pattern runs without a value for this template parameter |
| `pattern.not_connected` | `node` | the node is not connected to the rest of the required pattern |
| `pattern.optional_unattached` | `edge` | an optional edge touches neither the required pattern nor an earlier optional edge |
| `pattern.not_representable` | `part` | the way back: the text holds `part`, which a pattern cannot (answered as `representable: false`) |
| `pattern.gsql_name` | `what`, `name` | TigerGraph: a graph, type or property name that is not plain (letters, digits and `_`) |
| `pattern.gsql_operator` | `op` | TigerGraph: `contains`, `startsWith`, `endsWith`, `isNull`, `isNotNull` or `inRange` |
| `pattern.gsql_optional` | `edge` | TigerGraph: an optional edge |
| `pattern.gsql_one_type` | `node` | TigerGraph: a node with more than one type |
| `pattern.gsql_ids_type` | `node` or `name` | TigerGraph: ids on a node without a type, or one id parameter for two types |
| `pattern.limit_reached` | `limit` | notice: the matches reached the pattern's limit; more were not counted |
| `pattern.values_found` | `name`, `found`, `total`, `duplicates`, `empty` | notice: how many values of a list the result holds |
| `pattern.unsupported_source` | `kind` | `422 validation`: compile or read back on a source that is not Neo4j, Memgraph or TigerGraph |
| `graph.schema_unsupported` | | `query_rejected`: the source has no graph schema |
| `plan.not_available_gsql` | | `available: false` in a plan: TigerGraph gives no plan for GSQL |
| `plan.unsupported` | | `available: false` in a plan: the kind has no plans |
| `plan.empty` | | `available: false` in a plan: the database sent none |

### Dashboard variables (`422 validation`, `field: variables`, unless noted)

| Reason | Params | When |
|---|---|---|
| `variables.too_many` | `max` | more than `max` variables |
| `variables.name_invalid` | `name` | not a variable name |
| `variables.too_large` | `bytes` | all values together exceed `bytes` |
| `variables.unknown` | `name` | the dashboard has no such variable |
| `variables.constant` | `name` | a value was sent for a constant |
| `variables.not_an_option` | `name`, `value` | a custom variable's value outside its options |
| `variables.value_type` | `name` | not a value or a list of values |
| `variables.list_too_long` | `name`, `max` | a list of more than `max` values (1,000); give "All" a custom value |
| `variables.all_options_failed` | `name`, `detail` | a shared, saved or sent "All" (`$__all`) of a query variable without a custom value needed its options query, and that failed; the code is the query's (`datasource_error`, `query_timeout`, ...), `detail` its message (no `field`) |
| `variables.all_unresolved` | `name` | the preview got "All" (`$__all`) for a variable that the saved dashboard named by `dashboardId` cannot fill in (none named, or not a saved variable offering "All") |
| `variables.self_dependency` | `name` | the options request sends the variable's own value |
| `variables.invalid` | `detail` | the preview's `variable` breaks the model's rules (`field: variable`) |
| `variables.regex_invalid` | `detail` | the variable's regex does not compile (`field: regex`) |
| `variables.not_a_query` | `name` | options asked for a variable that is not of type `query` (no `field`) |
| `variables.not_a_frame` | | the variable's query does not answer a table and has no `valuesFrom` for its shape, or answers a table and has one (no `field`) |
| `variables.filters_invalid` | `name` | an ad hoc variable's value is not a list of `{key, operator, value}` within the bounds |
| `variables.filters_too_many` | `max` | the ad hoc variables hold more than `max` filters together (20) |
| `variables.datasource_forbidden` | `name` | `403 forbidden`: a data source picked other than the default that the caller may not query (or that does not exist) |
| `variables.datasource_kind` | `name` | a picked data source of another kind than the variable's, or whose name its regex leaves out |
| `variables.datasource_missing` | `name` | a target on `$name` whose data source variable has no source |

### Field distributions

| Reason | Params | When |
|---|---|---|
| `distribution.path_length` | `max` | `422 validation`, `field: path`: not 1 to `max` steps |
| `distribution.path_too_long` | `max` | `422 validation`, `field: path`: the keys hold more than `max` bytes together |
| `distribution.path_invalid` | | `422 validation`, `field: path`: no key at all, or a key with a NUL character |
| `distribution.size` | `max` | `422 validation`, `field: top` or `bins`: outside 1 to `max` |
| `distribution.unsupported` | `kind` | `422 query_rejected`: the kind computes no distribution in the source; the UI counts the loaded documents |

### Analysis steps and expressions

The browser shows these at the step; the export routes answer them as `422 validation` with
`field: steps` (docs/api/settings-dashboards.md, "Analysis steps"). `type` params are field types (`time`, `number`, `int64`,
`decimal`, `date`, `string`, `bool`, `json`), `left`, `right`, `expected`, `found`, `first` and `second` in
`expression.*` are expression types (`number`, `text`, `bool`, `time`, `null`).

| Reason | Params | When |
|---|---|---|
| `steps.invalid` | `detail` | the steps sent with an export are not valid steps |
| `query.steps` | `detail` | the graph steps of a query item are not valid (`422 validation`, `field: queries`) |
| `steps.not_graph` | `frame` | a graph step reads a query that answered no graph |
| `steps.not_trace` | `frame` | a trace step (`filterSpans`, `criticalPath`, `spanTable`, `traceTable`, `serviceMap`, `spanTree`) reads a query that answered no trace |
| `steps.trace_needs_projection` | `frame` | another step reads a `trace` result; a trace is read only through the trace steps |
| `steps.pattern` | `pattern` | a step's name or row pattern is no regular expression of the shared subset (settings-dashboards.md) |
| `steps.filter_value` | `field`, `value` | a filter rows condition's value cannot be compared with the field's type |
| `steps.stack_types` | `field`, `first`, `other` | stack tables: one field name has two types in the tables |
| `steps.result_rows` | `max` | the step would make more than `max` rows |
| `steps.trace_graph_large` | `step`, `spans`, `limit` | a service map or span tree (`step`) would read more than `limit` spans (100,000); the step runs with `confirmLarge` |
| `trace.no_root` | `count` | notice: `count` traces have no root span (a cycle, or spans that name themselves as parent); their critical path starts at their earliest span |
| `trace.span_id_duplicate` | `count` | notice: `count` spans share their id with another span of their trace; they got `#2`, `#3`, ... |
| `steps.pushdown_shape` | | the database answered a graph step in another form; the step then runs on the server |
| `steps.failed` | | the graph steps stopped unexpectedly on the server (`internal`) |
| `steps.algorithm_timeout` | `seconds` | a graph algorithm step computed longer than its time limit (`datasources.algorithm_timeout_secs`) and was stopped |
| `steps.algorithm_too_large` | `nodes`, `maxNodes` | the result has more nodes than a graph algorithm step reads (`datasources.algorithm_max_nodes`, a fifth for the costly steps); nothing was computed |
| `steps.algorithm_memory` | `neededMb`, `maxMb` | a graph algorithm step would need more memory than allowed (`datasources.algorithm_max_memory_bytes`), estimated before it starts |
| `steps.algorithm_bound` | `param`, `max` | a parameter of a graph algorithm step (`maxCount`, `maxLength`, `k`, `maxPaths`, `topK`) is above the server or organization setting |
| `steps.algorithm_answer` | | the database's algorithm library answered in a form Kalzit does not read; the step may run with `"place": "server"` |
| `algorithm.no_library` | | the source has no graph algorithm library Kalzit uses, or not the one the step was planned for; the server computes the step itself, nothing to do |
| `algorithm.unsupported` | `detail` | the source's algorithm library lacks the procedure or syntax the step needs (not installed, or an older version); the server computes the step itself and does not ask the library again for ten minutes; installing or updating the library lets the database compute it |
| `algorithm.timeout` | `detail` | the source's algorithm library did not finish the step in time; the server computes the step itself and for ten minutes does not ask the library for that step on results of the same size or larger (by powers of two of nodes plus edges) |
| `algorithm.local` | | the `reason` of a graph algorithm step that ran on the server (`steps[]`, not an error): the step needs only the result, which is already on the server |
| `algorithm.not_in_library` | | step `reason`: the source's library has no read-only variant of the algorithm limited to the result |
| `algorithm.enumerating` | | step `reason`: the step lists paths or cycles, which runs on the server with its count and length bounds |
| `algorithm.not_cancellable` | | step `reason`: the source cannot stop a running library procedure (Memgraph), so the steps whose work grows fastest always run on the server |
| `algorithm.option` | | step `reason`: the library does not offer an option the step uses (a label filter, a direction, ...) |
| `algorithm.isolated_nodes` | | step `reason`: the library's projection leaves out nodes without edges, which would change the answer |
| `algorithm.empty` | | step `reason`: nothing to compute, the result has no edges or no nodes |
| `algorithm.library_failed` | | step `reason`: the library failed or did not answer in time; the server computed the same result |
| `algorithm.place_server` | | step `reason`: the step asks to run on the server (`"place": "server"`) |
| `algorithm.answer_unreadable` | | step `reason`: the library answered in a form Kalzit does not read; nothing is guessed, the step fails with `steps.algorithm_answer` and can run with `"place": "server"` |
| `algorithm.answer` | `detail` | the TigerGraph algorithm query answered without its edge count or values; the server computes the step |
| `algorithm.not_installed` | `name`, `detail` | step `reason` (TigerGraph): Kalzit's algorithm query is not installed on the graph, or takes other parameters; the server computes the step and does not ask again for ten minutes |
| `algorithm.not_verified` | `name`, `detail` | step `reason` (TigerGraph): the algorithm query cannot be shown to only read (its text is unreadable and it is not approved, TigerGraph marks it as changing data, an older version Kalzit installed, or TigerGraph 3.x); the server computes the step |
| `algorithm.busy` | | step `reason` (TigerGraph): Kalzit is installing or removing the source's algorithm queries right now; the server computes the step this time, and the next run asks the database again |
| `algorithm.changed_in_database` | `name` | step `reason` (TigerGraph): the query Kalzit installed no longer has the text whose checksum Kalzit stored; it does not run until an administrator installs it again |
| `algorithm.subgraph_differs` | `database`, `result` | step `reason` (TigerGraph): the database holds other edges between the result's vertices than the result, so the query's answer would differ; the server computes the step |
| `analysis.paths_cut` | `shown`, `total` | notice: only `shown` of `total` shortest paths are listed (the step's `maxCount`); a higher bound lists more |
| `analysis.cycles_cut` | `limit` | notice: the cycle step stopped at `limit` cycles (its `maxCount`); there are more, how many is not counted |
| `analysis.paths_too_long` | `maxLength`, `edges` | notice: no path fits within `maxLength` edges, the shortest has `edges`; a higher `maxLength` finds it |
| `steps.weight_invalid` | `edge`, `key` | the weight property of an edge is no number of 0 or more |
| `steps.node_missing` | `node` | a path or reachability step names a node the result does not have |
| `steps.frame_missing` | `frame` | no table of that query: it answered no table, or a join used it up |
| `steps.field_missing` | `field` | the table has no such field |
| `steps.field_ambiguous` | `field` | several fields have this name |
| `steps.field_type` | `field`, `type` | the field's type does not fit the step (a sum of text) |
| `steps.name_taken` | `name` | the step's result field has the name of an existing field |
| `steps.no_time_field` | `frame` | a join or comparison by time on a table without a time field |
| `steps.key_types` | `left`, `right` | join key fields of types that cannot be matched |
| `steps.too_many_rows` | `max` | the join would make more than `max` rows |
| `steps.too_many_columns` | `max` | the pivot would make more than `max` fields |
| `steps.too_many_cells` | `max` | the step would make more than `max` cells (rows times fields); checked before it builds them |
| `steps.too_much_text` | `max` | the steps of one run would make more than `max` UTF-16 units of text (calculated text and the copies a join makes) |
| `steps.timeout` | `seconds` | the steps took longer than their time limit (in an export: `503 busy`, reason `export.too_slow`) |
| `steps.cancelled` | | the client went away while its export was made (nobody receives this answer) |
| `expression.empty` | | the expression is empty |
| `expression.too_long` | `max` | longer than `max` characters |
| `expression.too_deep` | `max` | nested deeper than `max` levels |
| `expression.syntax` | `at` | unexpected input at character `at` |
| `expression.unclosed` | `at` | a parenthesis, quote or bracket opened at `at` is not closed |
| `expression.number` | `at` | the number at `at` is too large |
| `expression.unknown_function` | `name` | no such function |
| `expression.arguments_exact` | `name`, `count` | the function takes `count` values |
| `expression.arguments_range` | `name`, `min`, `max` | the function takes `min` to `max` values |
| `expression.arguments_min` | `name`, `min` | the function takes at least `min` values |
| `expression.unit` | | `startOf` needs a unit in quotes |
| `expression.unknown_field` | `field` | the table has no such field |
| `expression.ambiguous_field` | `field` | several fields have this name |
| `expression.field_type` | `field`, `type` | a JSON field cannot be used in an expression |
| `expression.operand_types` | `operator`, `left`, `right` | the operator cannot combine these types |
| `expression.argument_type` | `name`, `position`, `expected`, `found` | a function's value of the wrong type |
| `expression.mixed_types` | `name`, `first`, `second` | `if`, `coalesce`, `min` or `max` mix types |
| `expression.null_compare` | | a comparison with `null`; `isnull(...)` is meant |
| `expression.no_type` | | the expression is always empty |
| `expression.text_too_long` | `max` | a row's text would be longer than `max` UTF-16 units (Excel's limit for a cell) |

### Export (`422 validation`)

| Reason | Params | When |
|---|---|---|
| `export.no_queries` | | the panel has no query |
| `export.frame_missing` | `frame` | no result with this reference id after the steps (`field: frame`) |
| `export.format_unsupported` | `shape`, `format` | the format does not write results of this shape (`field: format`); a step makes a table |
| `export.scope_too_large` | `max` | a graph's `graph` scope names more than `max` nodes (`field: graph`) |
| `export.too_many_nodes` | `max` | a held graph result's export names more than `max` nodes (`field: nodes`) |
| `export.too_many_rows` | `max` | Excel takes at most `max` rows |
| `export.too_many_columns` | `max` | Excel takes at most `max` columns |
| `export.too_many_events` | `max` | an audit log export would hold more than `max` events (docs/api/settings-dashboards.md) |
| `export.failed` | `detail` | the file could not be written |
| `export.too_large` | `max` | the file would be larger than `max` bytes |
| `export.too_slow` | | `503 busy`: an export (of data or of the audit log) took longer than 5 minutes to make its file; for a data export the time counts from the queries' answers |
| `request.filter_too_long` | `max` | an audit log filter is longer than `max` characters (`field` names it) |
| `export.busy` | | `503 busy`: as many exports as the server makes at once are running; try again shortly |
| `export.user_busy` | | `503 busy`: the user has an export running (making or sending its file) |
| `export.disk_space` | `free`, `needed` | `503 busy`: too little free disk space to make the file |
| `graph_actions.busy` | | `503 busy`: as many quick actions of the graph canvas as the server runs at once are running; try again shortly |
| `graph_actions.user_busy` | | `503 busy`: the user has a quick action of the graph canvas running |
| `graph_actions.too_large` | `maxNodes`, `maxEdges` | the graph sent for a quick action has more nodes or edges than a canvas holds |
| `export.stalled` | | audit only (`data.export_aborted`): the client took no chunk for 60 s |
| `export.download_too_long` | | audit only: the download needed more than 15 minutes |
| `export.client_gone` | | audit only: the client went away during the download |
| `export.audit_failed` | | audit only: the entry of the export could not be written, so the download was broken off |
| `export.time_zone_unknown` | | `timeZone` is not a known time zone (`field: timeZone`) |
| `export.week_start_unknown` | | `weekStart` is not `monday`, `sunday` or `saturday` (`field: weekStart`) |

### Dashboards (`422 validation`, `field: model`)

| Reason | Params | When |
|---|---|---|
| `dashboards.panel_options` | `panel`, `detail` | a panel the save adds or changes (a dashboard, or a library panel) or the visualization of a saved analysis has options or field options the server refuses: `panel` is its title (else its id, for a library panel its name, for an analysis its title), `detail` names the option |
| `dashboards.plugin_panel_options` | `panel`, `plugin`, `code`, `detail` | a plugin panel the save adds or changes (a dashboard, a library panel or the visualization of a saved analysis) has an option its manifest does not declare (`code` `panel.option_unknown`) or a value that does not fit the declared option, its type, range or choices (`panel.option_invalid`); checked while the plugin may be shown. `panel` is named as for `dashboards.panel_options`, `plugin` is the panel plugin, `detail` names the option and what fits |

### Sources and the server (`datasource_error` unless noted)

| Reason | Params | When |
|---|---|---|
| `source.error` | `detail` | the database or Prometheus answered an error |
| `source.no_answer` | | the server sent no answer |
| `source.connect_refused` | `address` | the server at `address` (`host:port`) refused the connection: nothing listens there (it is down or restarting) or a firewall rejects it; reported within a few seconds, not after the connect timeout |
| `source.connect_timeout` | `address`, `seconds` | no connection to `address` within `seconds` (the server does not answer) |
| `source.pool_timeout` | `seconds` | the server takes connections, but none of the source's pool was free within `seconds` (every connection busy, or logging in takes that long); a refused connection setup answers its own reason instead |
| `source.connect_failed` | `address`, `detail` | the connection to `address` failed for another reason; `detail` is the system's text |
| `source.auth_failed` | `detail` | the server refused the login (wrong user name, password or token, or a login that may not sign in), told by the server's error code: PostgreSQL SQLSTATE `28P01`/`28000`, MySQL and MariaDB 1045/1698, SQL Server 18456, ClickHouse 516/192/193/194, Neo4j `Neo.ClientError.Security.Unauthorized`, MongoDB `AuthenticationFailed`, and HTTP `401` from Prometheus, Loki, InfluxDB, Elasticsearch, OpenSearch and HTTP JSON; a token request BigQuery or Databricks refuses, and a JWT Snowflake refuses (`390144` and related); `detail` is the server's text without secrets, shown only as the secondary detail |
| `source.protocol_error` | `detail` | the database or its driver could not read a value of the query or of its answer (PostgreSQL SQLSTATE `08P01`/`22P03`, such as "insufficient data left in message", and driver decoding errors), most often a variable whose value does not fit the type the query expects there; `detail` is the technical text, shown only as the secondary detail |
| `source.connection_lost` | `detail` | the connection broke while in use (closed or reset by the server, for example after a restart); `detail` is the driver's text (such as `early eof`), shown only as the secondary detail. A read-only query on a pooled connection that breaks before any result arrived is run once more on a fresh connection first |
| `sqlite.open_failed` | `detail` | the SQLite file cannot be opened |
| `mysql.no_time_limit` | | the server supports neither `max_execution_time` nor `max_statement_time` |
| `mssql.login_timeout` | | SQL Server did not complete the login in time |
| `mongodb.login_not_read_only` | `action`, `resource` | the login may do more than read (also `422 validation` with `field: user` when saving) |
| `mongodb.privileges_unknown` | | a login is set, but the server reports no login or no privileges for it (also `422 validation` with `field: user` when saving) |
| `mongodb.access_control_off` | | the server checks no access rights (also `422 validation` when saving) |
| `mongodb.no_server` | `detail` | no suitable MongoDB server answered in time |
| `mongodb.srv_lookup` | `detail` | the SRV or TXT lookup failed |
| `mongodb.streams_limit` | `max` | live updates: `max` change streams of this source are open; further subscriptions poll (`live.streams_limit`) |
| `prometheus.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `prometheus.not_an_api_response` | `status` | the server answered without a Prometheus API response |
| `prometheus.error` | `status`, `detail` | Prometheus answered an error |
| `prometheus.result_type` | `type` | an unexpected result type |
| `prometheus.helper_label` | `name` | a helper's `label` is no label name |
| `prometheus.helper_metric` | `name` | a helper's `metric` is no metric name |
| `prometheus.helper_filter` | | a helper's `filter` holds brackets, braces, parentheses, `#` or `or` outside its strings |
| `clickhouse.credentials_invalid` | | the user or password contains characters a header cannot carry |
| `clickhouse.error` | `code`, `detail` | ClickHouse answered an error (`code`: its error code) |
| `clickhouse.not_clickhouse` | `status` | the server answered without a ClickHouse answer |
| `clickhouse.tls` | `detail` | `clickhouse_native`: TLS failed (the certificate, the CA) |
| `clickhouse.login_timeout` | | `clickhouse_native`: the login did not finish in time |
| `clickhouse.block_invalid` | `detail` | `clickhouse_native`: a block claims more rows than its columns hold, or rows without columns |
| `graphite.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `graphite.not_graphite` | | the server answered without a Graphite answer |
| `graphite.error` | `status`, `detail` | Graphite answered an error (its page's text, cut short) |
| `zabbix.credentials_invalid` | | the API token contains characters a header cannot carry |
| `zabbix.not_zabbix` | | the server answered without a Zabbix API answer |
| `zabbix.error` | `code`, `detail` | Zabbix answered a JSON-RPC error (a refused token is `source.auth_failed`) |
| `zabbix.http_error` | `status`, `detail` | Zabbix answered an HTTP error |
| `redis.tls` | `detail` | TLS failed (the certificate, the CA) |
| `redis.login_timeout` | | the login did not finish in time |
| `redis.error` | `detail` | Redis answered an error |
| `redis.no_permission` | `detail` | Redis refused the command for the user (`NOPERM`) |
| `redis.reply_too_large` | | the answer is larger than the response size limit |
| `redis.not_redis` | | the server does not answer in RESP |
| `redis.unexpected_reply` | `name` | the command answered in a form Kalzit does not read |
| `oracle.error` | `code`, `detail` | Oracle answered an error (`code`: `ORA-nnnnn`) |
| `oracle.definition_changed` | `code`, `detail` | ORA-01466: the table was created or changed just before the read; trying again in a moment helps |
| `oracle.listener_refused` | `detail` | the listener refused the connection (an unknown service name, say) |
| `oracle.redirect_refused` | | the listener redirected the connection, which Kalzit does not follow |
| `oracle.statement_failed` | | Oracle refused the statement and closed the session without its error (Oracle Free does so for a table or view that does not exist, a change in a read-only transaction, missing privileges, or a table changed a moment ago) |
| `oracle.encryption_required` | | the server requires native network encryption, which Kalzit does not speak; use TLS |
| `bigquery.key_missing` | | no service account key is stored |
| `bigquery.key_invalid` | `detail` | the service account key is no JSON key file of a service account, or its private key cannot be read (`detail: encrypted` for an encrypted key) |
| `bigquery.subject_token_unreadable` | `detail` | workload identity: the token file cannot be read |
| `bigquery.error` | `code`, `detail` | BigQuery answered an error (`code`: its reason, such as `notFound` or `accessDenied`) |
| `bigquery.not_an_api_response` | `status` | the server answered without a BigQuery API answer |
| `snowflake.private_key_missing` | | no private key is stored |
| `snowflake.private_key_invalid` | `detail` | the private key cannot be read (`detail: encrypted` for an encrypted key) or a JWT cannot carry it |
| `snowflake.error` | `code`, `detail` | Snowflake answered an error (`code`: its error code, such as `002003`) |
| `snowflake.not_an_api_response` | `status` | the server answered without a Snowflake SQL API answer |
| `databricks.credentials_missing` | | no access token, or no OAuth client ID or secret, is stored |
| `databricks.credentials_invalid` | | the token or OAuth credentials contain characters a header cannot carry |
| `databricks.error` | `code`, `detail` | Databricks answered an error (`code`: its error code, such as `BAD_REQUEST`) |
| `databricks.not_an_api_response` | `status` | the server answered without a Statement Execution API answer |
| `databricks.statement_state` | `state` | the statement ended as `state` (`CANCELED`, `CLOSED`) without a result |
| `influxdb.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `influxdb.error` | `status`, `detail` | InfluxDB answered an error |
| `influxdb.not_an_api_response` | | the server did not answer like InfluxDB |
| `loki.credentials_invalid` | | the credentials or tenant contain characters a header cannot carry |
| `loki.error` | `status`, `detail` | Loki answered an error |
| `loki.not_an_api_response` | `status` | the server answered without a Loki API response |
| `tempo.credentials_invalid` | | the credentials or tenant contain characters a header cannot carry |
| `tempo.error` | `status`, `detail` | Tempo answered an error (a TraceQL syntax error, say) |
| `tempo.not_an_api_response` | `status` | the server answered without a Tempo API response |
| `jaeger.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `jaeger.error` | `status`, `detail` | Jaeger answered an error |
| `jaeger.not_an_api_response` | `status` | the server answered without a Jaeger query API response |
| `trace.not_found` | `id` | the source holds no trace with this id |
| `elasticsearch.error` | `status`, `detail` | Elasticsearch or OpenSearch answered an error (`detail`: its type and reason) |
| `elasticsearch.not_an_api_response` | `status` | the server answered without a search API response |
| `elasticsearch.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `file.read_failed` | `detail` | the file cannot be read |
| `file.too_large` | `bytes` | a JSON file is larger than `bytes` |
| `file.json_invalid` | `detail` | the JSON file is not valid JSON |
| `file.ndjson_line_invalid` | `line`, `detail` | a line of an NDJSON file is not valid JSON |
| `csv.unclosed_quote` | `line` | a quoted field from `line` is never closed |
| `csv.too_many_columns` | `max` | the CSV file has more than `max` columns |
| `http_json.status` | `status`, `detail` | the server answered an error status |
| `http_json.not_json` | `status`, `detail` | the answer is not JSON |
| `http_json.path_missing` | `path` | the answer has nothing at `documentsPath` |
| `http_json.redirect_refused` | `path` | `query_rejected`: the server redirected outside the source's URL |
| `http_json.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `bolt.protocol` | `detail` | the server broke the Bolt protocol (or speaks no version Kalzit does) |
| `bolt.tls` | `detail` (when known) | TLS could not be set up or failed |
| `bolt.login_timeout` | | the server did not complete the login in time |
| `bolt.too_large` | | a single message was larger than the response size limit |
| `memgraph.user_can_write` | `privileges` | the Memgraph user has privileges beyond reading (writing clauses, `READ_FILE`, `AUTH`, `TRIGGER`, `STREAM`, `CONFIG`) and `allowWriteCapableUser` is off |
| `memgraph.privileges_unverifiable` | `detail` | the check of the Memgraph user's privileges failed for another reason |
| `tigergraph.user_can_write` | `privileges` | the TigerGraph user may do more than read (privileges or roles beyond a reader's, or superuser) |
| `tigergraph.privileges_unverifiable` | | the user's roles and privileges cannot be read |
| `tigergraph.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `tigergraph.not_an_api_response` | `status` | the server answered without a TigerGraph API response |
| `tigergraph.error` | `status`, `detail` | TigerGraph answered an error |
| `tigergraph.no_token` | | the token endpoint answered without a token |
| `tigergraph.auth_disabled` | | a warning of a passed Test connection (`warnings`), not a failure: REST++ answers without a token |
| `tigergraph.redirect_refused` | `path` | `query_rejected`: TigerGraph answered a request with a redirect |
| `arangodb.user_can_write` | `privileges` | the ArangoDB user has `rw` on the database or a collection of it and `allowWriteCapableUser` is off |
| `arangodb.privileges_unverifiable` | | the user's access levels cannot be read (or no user is set) and `allowWriteCapableUser` is off |
| `arangodb.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `arangodb.not_an_api_response` | `status` | the server answered without an ArangoDB API response |
| `arangodb.error` | `status`, `detail` | ArangoDB answered an error (a syntax error of the query among them) |
| `gremlin.url_scheme` | `field` | `422 validation`: the URL does not start with `ws://` or `wss://` |
| `gremlin.tls` | `detail` (when known) | TLS could not be set up or failed |
| `gremlin.handshake` | `detail` | the WebSocket handshake failed or did not finish in time |
| `gremlin.not_an_api_response` | | the server answered without a Gremlin Server response |
| `gremlin.server_timeout` | `detail` | Gremlin Server stopped the traversal at its own time limit |
| `gremlin.error` | `status`, `detail` | Gremlin Server answered an error |
| `couchbase.user_can_write` | `privileges` | the Couchbase user has roles beyond reading and `allowWriteCapableUser` is off |
| `couchbase.privileges_unverifiable` | | the user's roles cannot be read (`system:my_user_info`) and `allowWriteCapableUser` is off |
| `couchbase.credentials_invalid` | | the credentials contain characters a header cannot carry |
| `couchbase.not_an_api_response` | `status` | the server answered without a query service response |
| `couchbase.error` | `status`, `detail` | the query service answered an error |
| `http.timeout` | | the HTTP request timed out |
| `http.too_large` | `bytes` | the answer exceeded `bytes` |
| `http.failed` | `detail` | the HTTP request failed |
| `secrets.unreadable` | | the source's secrets cannot be read |
| `secrets.undecryptable` | `field` | a stored secret cannot be decrypted (key changed) |
| `settings.stored_invalid` | | the stored settings no longer fit the kind |
| `server.shutting_down` | | the server is shutting down |
| `internal` | | an unexpected failure; see the server log (the error carries `requestId`, which the log line names too) |
| `jira.credentials_invalid` | | Jira: the credentials contain characters a header cannot carry |
| `jira.credentials_missing` | `field` | Jira: the email and API token (Cloud) or the personal access token (Data Center) are missing |
| `jira.cloud_id_unknown` | `field` | Jira Cloud: the site named no cloud ID, which an API token with scopes needs |
| `jira.captcha` | | Jira asks the account to sign in in the browser first (`X-Seraph-LoginReason: AUTHENTICATION_DENIED`) |
| `jira.not_visible` | `detail` | Jira does not show the project, board or issue to the source's account (`403` or `404`) |
| `jira.rate_limited` | `seconds` (when known) | Jira kept answering `429`, or asked for a wait longer than the query may take |
| `jira.http_error` | `status`, `detail` | Jira answered another error |
| `jira.not_jira` | `field` | a server answered at the address, but not Jira |
| `jira.no_software` | | no boards: sprints need Jira Software, or the account sees no board; also a warning of a passed test |
| `jira.wrong_deployment` | `field`, `detected`, `version` | the test found the other deployment (Cloud or Data Center) |

### Health and notices

| Reason or notice code | Params | Meaning |
|---|---|---|
| `health.connected` | `engine`, `version`, `edition` | connected (`ok: true`); `edition` only for graph kinds that report it |
| `health.connected_admin_login` | `engine`, `version` | connected, but the login has administrator rights |
| `health.connected_read_only` | `engine`, `version` | SQLite: connected, the file is opened read-only |
| `health.prometheus_answered` | `engine` | the Prometheus API answered |
| `health.search_answered` | | Elasticsearch/OpenSearch: searching works, but the login may not read the cluster version |
| `health.file_readable` | `format`, `bytes` | the file can be read |
| `health.http_json_answered` | `status` | the URL answered JSON |
| `health.connected_write_capable` | `engine`, `version`, `privileges`, `edition` | Memgraph, ArangoDB, Couchbase: connected, but the user may write (`allowWriteCapableUser` is on) |
| `frame.row_limit` | `rows` | notice: the result was cut at `rows` rows |
| `frame.size_limit` | | notice: the result was cut at the response size limit |
| `frame.binary_hidden` | `column` (SQLite) | notice: binary values are not shown |
| `frame.type_unsupported` | `column`, `type` | notice: a column type the server cannot show |
| `frame.value_mismatch` | `column`, `count` | notice: `count` SQLite values of `column` do not fit its type and are empty |
| `frame.fill_no_time` | | notice: `$__timeGroup(..., fill)` found no time column, so no gaps were filled |
| `frame.fill_order` | `column` | notice: the times in `column` do not rise from row to row (one row per bucket, ordered), so no gaps were filled |
| `frame.fill_row_limit` | `rows` | notice: filling the gaps would take more than `rows` rows, so none were filled |
| `frame.value_rounded` | `column`, `count` | notice: `column` holds decimals, so `count` whole numbers beyond 2^53 in it are rounded |
| `prometheus.warning` | `detail` | notice: a warning from Prometheus |
| `query.filters_not_applied` | | notice: the target runs on a source picked through a data source variable, and the dashboard's ad hoc filters belong to the variable's default source, so they did not narrow it |
| `bigquery.bytes_estimate` | `bytes` | notice: BigQuery's dry run estimated that the query reads `bytes` bytes |
| `prometheus.infinite` | `count` | notice: values that were +Inf or -Inf, which have no JSON number, are shown empty |
| `graphite.no_series` | | notice: no series matched the target |
| `zabbix.no_items` | | notice: no item matched the query |
| `zabbix.items_capped` | `items` | notice: more items matched; only the first `items` are read |
| `zabbix.binary_skipped` | `items` | notice: items of the binary type are not read (their IDs) |
| `redis.search_total` | `total` | notice: how many documents match an `FT.SEARCH` |
| `redis.scan_more` | `cursor` | notice: a `SCAN` family command has more entries; run it again with this cursor |
| `oracle.lob_skipped` | | notice: CLOB or BLOB values too large to come inline are shown empty |
| `oracle.type_unsupported` | | notice: values of object, cursor and vector types are shown empty |
| `loki.warning` | `detail` | notice: a warning from Loki |
| `elasticsearch.aggregation_skipped` | `name` | notice: an aggregation answers no numbers and is left out |
| `elasticsearch.timed_out` | | notice: the search timed out on the server; the result may be incomplete |
| `elasticsearch.shard_failures` | `count` | notice: `count` shards failed; the result may be incomplete |
| `csv.extra_fields` | `count` | notice: `count` rows have more fields than the header |
| `csv.legacy_encoding` | | notice: the file is not UTF-8 and was read as Windows-1252 |
| `documents.limit` | `limit` | notice: the set was cut at `limit` documents |
| `documents.size_limit` | | notice: the set was cut at the response size limit |
| `documents.binary_hidden` | `path` | notice: binary values at `path` are not shown |
| `documents.schema_cut` | | notice: the schema lists only the paths that fit the response size limit |
| `graph.node_limit` | `limit` | notice: the graph was cut at `limit` nodes |
| `graph.edge_limit` | `limit` | notice: the graph was cut at `limit` edges |
| `graph.size_limit` | | notice: the graph was cut at the response size limit |
| `graph.row_limit` | `limit` | notice: the graph was cut after `limit` records (the row limit) |
| `trace.span_limit` | `limit`, `traces`, `kept` | notice: `traces` traces had more than `limit` spans (10,000); each kept exactly `limit` (`kept` in all): roots first, then error spans, then the earliest others |
| `trace.size_limit` | | notice: the trace was cut at the response size limit |
| `trace.search_limit` | `limit` | notice: a search found as many traces as it asked for (`limit`); there may be more |
| `graph.columns_omitted` | `columns` | notice: these columns or printed values hold no graph elements and are not in the graph |
| `graph.paths_cut` | `count` | notice: `count` paths are left out because the graph was cut (a plugin's result beyond the limits) |
| `graph.incomplete` | | notice: the read ended early (the request closed or the time ran out); the graph holds what was read |
| `graph.snapshot_levels_gone` | | notice on a snapshot's frozen graph: its view is kept by label, because the community or component groups of the creator's held result were not at hand (released, or never worked out) |
| `graph.snapshot_levels_forbidden` | | notice on a snapshot's frozen graph: its view is kept by label, because community and component levels need `datasources:query` on the source |
| `graph.snapshot_filters_unsupported` | | notice on a snapshot's frozen graph: it keeps nothing of the graph, because the panel hides nodes by a lifetime or a value read as a time, which a held result does not take (leaving the filter out would show what the panel hides) |
| `graph.snapshot_levels_unsuitable` | | notice on a snapshot's frozen graph: its view is kept by label, because the result read for the snapshot does not divide by the view's levels |
| `graph.result_gone` | `cause` | a held graph result is not there: `gone` (released, expired or unknown), `rights` (the right to read it is lost) or `elsewhere` (another server holds it); run the query again |
| `graph.hold_busy` | | the server holds as many large graph results as its memory allows; try again later |
| `graph.draw_budget` | `nodes`, `max`, `next` | the nodes to open do not fit into the free places (`max`); `next` says whether the group can be divided further |
| `graph.group_unknown` | | the held result has no such group (with these levels and filters) |
| `graph.level_invalid` | | the grouping levels, groups to divide or ids are not valid (too many, or the first level names a label) |
| `graph.level_forbidden` | | community and component levels on a panel's result need `datasources:query` on its source |
| `graph.property_unsuitable` | `key` | the property has mostly distinct text values and divides into no useful groups |
| `graph.filter_invalid` | | the filters of a held result request are not valid |
| `graph.filter_unsupported` | `filter` | lifetimes (`until`) and values read as times (`format`) do not work on a held result yet; visitors of a public link get it for a panel whose hiding filters hold one, with `filter` as that filter's place in the panel's set (from 0) |
| `graph.search_invalid` | | the search text is empty or too long |
| `graph.rows_invalid` | `max` | a table request of a held result names too many node ids or keys (`max`), or its text filter is too long |
| `plugin.part_skipped` | `count` | notice: a plugin sent `count` result parts of a newer protocol version, which were skipped |
| `jira.account_can_write` | | warning of a passed Jira test: the account may create issues; Kalzit never writes through the source |
| `jira.version_untested` | `version` | warning of a passed Jira test: a Data Center release older than 10.3 |
| `jira.waited` | `seconds` | notice: Jira slowed Kalzit down and it waited as asked |
| `jira.requests` | `requests` | notice: how many requests the query sent to Jira |
| `jira.issue_limit` | `limit`, `max`, `total` (when known) | notice: only the first `limit` of about `total` issues are read |
| `jira.no_issues` | | notice: the JQL is valid but matches no issue |
| `jira.field_unknown` | `field` | notice: Jira knows no field with this id |
| `jira.counted` | `issues`, `interval`, `timeZone` | notice: how a time series was counted |
| `jira.no_sprints` | | notice: the board has no sprint in these states |
| `jira.link_issue_limit` | `limit`, `max`, `total` (when known) | notice: the graph holds only the first `limit` issues of the JQL |
| `jira.no_links` | `issues` | notice: the issues match, none is linked to another |
| `jira.outside_nodes` | `count` | notice: so many nodes lie outside the JQL (`outside` is `true`) |
| `jira.mark_limit` | `limit`, `total` (when known) | notice: only the first `limit` annotations are shown |
| `jira.sprint_limit` | `max` | notice: only the newest `max` sprints are listed |
| `jira.people_hidden` | | notice: worklogs without names, per issue and day |
| `jira.worklog_limit` | `max` | notice: only the first `max` worklog entries are read |

### Live updates (docs/api/live.md)

In `error` and `closing` messages of a live connection, and in `status` messages (`reason`).

| Reason | Params | When |
|---|---|---|
| `live.invalid_message` | `detail` | `validation`: the message is not JSON, has an unknown `type` or fields, or a subscription lacks or doubles `panel`/`queries` or `timeRange`/`lastMs` |
| `live.duplicate_id` | | `validation`: the connection has a subscription with this `id` already |
| `live.too_many_subscriptions` | `max` | `validation`: the connection has `max` subscriptions already |
| `live.forbidden` | | `forbidden` or `not_found`: access to the subscription's dashboard or source, or the membership in the organization, ended; the subscription or the connection (close code 4003) ends |
| `live.unauthenticated` | | `unauthenticated`: the session ended; the connection closes (close code 4001) |
| `live.too_many` | `max` | `rate_limited`: the user has `max` live connections open already (close code 4029) |
| `live.server_busy` | `max` | `busy`: the server has `max` live connections open (close code 4029) |
| `live.slow_client` | | `busy`: the client did not take its messages in time (close code 4009) |
| `live.idle_timeout` | | `busy`: no subscription for a while, or the client stopped answering pings (close code 4008) |
| `live.shutting_down` | | `busy`: the server stops (close code 1001) |
| `live.source_unsupported` | | status: a source cannot report changes (a SQL source, a MongoDB server that is not a replica set, a pipeline that reads other collections), so the queries run every `refreshMs` |
| `live.changes_unavailable` | | status: a source's change feed could not be opened or failed; the queries run every `refreshMs` until it works again |
| `live.streams_limit` | | status: the source has as many change streams open as it allows; the queries run every `refreshMs` |
| `live.too_many_feeds` | `max` | `rate_limited`: the user follows `max` different feeds already |
| `live.feeds_busy` | `max` | `busy`: the server runs `max` feeds already |
| `live.memory_limit` | `max` | `busy`: the latest results would pass `max` bytes: those of the feeds one user started, of the organization, of the server, or one result. A new feed is refused (or ends with its first result); a running feed keeps its last result and says so in its `status` (without `max`) until a result fits again |
| `live.check_failed` | | `busy`: access could not be checked again (the database is busy) twice in a row; the subscription or the connection (close code 1011) ends |

### Updates (`422 validation` or `409 conflict`; also in the update status)

The update routes (docs/api/updates.md) answer these, and the status reports them for a check,
a download or an installation that ran in the background (`lastCheck.error`, `job.error`,
history `reasonCode`). `updates.mode_*` explain `mode.reason`, why a server only prepares.

| Reason | Params | When |
|---|---|---|
| `updates.no_trusted_key` | | this build trusts no release key, so nothing can be verified |
| `updates.signature_invalid` | | a signature does not match the manifest or a package entry |
| `updates.unknown_key` | `keyId` | signed with a key this build does not trust |
| `updates.manifest_invalid` | `detail` | the manifest or signature file is malformed, too large or not for Kalzit |
| `updates.no_package` | `platform`, `arch` | the release has no package for this server |
| `updates.wrong_platform` | `platform`, `arch`, `ours` | the uploaded package is for another platform |
| `updates.hash_mismatch` | | the package does not match its signed SHA-256 |
| `updates.size_mismatch` | | the package size differs from its signed size |
| `updates.too_large` | `max` | an upload part is larger than `max` bytes |
| `updates.downgrade` | `version`, `installed` | the release is older than the installed version (`409`) |
| `updates.already_installed` | `version` | this version runs already (`409`) |
| `updates.minimum_version` | `minimum` | the release needs at least `minimum` installed first (`409`) |
| `updates.source_unreachable` | `detail` | GitHub did not answer, or answered an error |
| `updates.source_refused` | `host` | a request or redirect would leave the release hosts |
| `updates.release_incomplete` | `version` | the release lacks its manifest, signature or package file |
| `updates.not_offered` | `version` | this version is not offered; check first (`409`) |
| `updates.busy` | | another update step runs (`409`) |
| `updates.pending` | | an installation is under way; the server restarts (`409`) |
| `updates.not_staged` | `version` | this version is not downloaded or uploaded (`409`) |
| `updates.manual_only` | `mode` | this server does not install on its own; `mode` is a `updates.mode_*` reason (`409`) |
| `updates.backup_unsupported` | | PostgreSQL: back the database up with pg_dump and confirm (`409`) |
| `updates.backup_failed` | `detail` | the database backup failed; nothing changed |
| `updates.smoke_test_failed` | `detail` | the new binary does not run on this server; nothing changed |
| `updates.install_failed` | `detail` | putting the files in place failed |
| `updates.rollback_unavailable` | `version` | that version or its backup is not kept (`409`) |
| `updates.rollback_needs_restore` | `version` | returning restores the database backup of that time; confirm with `restoreDatabase` (`409`) |
| `updates.rollback_restore_unsupported` | | PostgreSQL: returning across a database change needs your own restore (`409`) |
| `updates.schedule_out_of_range` | | the time is in the past, more than 7 days ahead, or the window end is not after it |
| `updates.schedule_missed` | | the server was not running during the planned window |
| `updates.upload_incomplete` | `part` | the upload lacks its `manifest`, `signature` or `package` |
| `updates.upload_unknown_part` | `part` | the upload has an unknown or repeated part |
| `updates.channel_mismatch` | | a preview release on the stable channel (`409`) |
| `updates.disk_full` | `needed` | the data folder's disk has less than `needed` bytes free for the upload (`409`) |
| `updates.rollback_unsigned` | `version` | the command line returns only to versions whose signed manifest was kept (`409`) |
| `updates.mode_windows_service` | | Windows, not running as the Windows service (`kalzit service install` or the MSI package); use `kalzit update apply` |
| `updates.mode_not_systemd` | | Linux, not started by systemd |
| `updates.mode_binary_not_writable` | | the service account cannot replace the binary |
| `updates.mode_container` | | a container: update the image instead |
| `updates.mode_unsupported_platform` | | this system has no update support |
| `updates.mode_deb` | | installed from the deb package: install the new release's deb with apt |
| `updates.mode_rpm` | | installed from the rpm package: install the new release's rpm with dnf |
| `updates.mode_cluster` | | other Kalzit servers use the same database: update each server on its own with its package (docs/operations/high-availability.md) |

### HTTPS certificates (ACME)

The routes are in docs/api/settings-dashboards.md, "HTTPS certificates". Saving and testing
answer `422 validation` with `error.field` set to the field the reason is about; the order
reasons appear in the status (`status.lastError`) and the audit log.

| Reason | Params | When |
|---|---|---|
| `acme.directory_url_invalid` | | `directoryUrl`: a custom directory needs an `https://` address |
| `acme.directory_ca_invalid` | | `directoryCa`: not PEM certificates |
| `acme.domains_missing` | | `domains`: ACME is on without a name |
| `acme.domains_too_many` | `max` | `domains`: more names than one certificate holds |
| `acme.domain_invalid` | `domain` | `domains`: not a public DNS name (`localhost`, one label, characters outside `a-z 0-9 - .`; international names in their `xn--` form) |
| `acme.domain_wildcard` | `domain` | `domains`: a wildcard name, which needs DNS-01 |
| `acme.domain_address` | `domain` | `domains`: an IP address |
| `acme.domain_unresolved` | `domain` | `domains`: the name does not resolve |
| `acme.email_invalid` | | `email`: not an email address |
| `acme.terms_not_accepted` | | `acceptTerms`: the CA's terms of service are not accepted |
| `acme.certificate_file_set` | | `enabled`: `tls.cert_file` and `tls.key_file` are configured; remove them to use ACME |
| `acme.https_off` | | `challenge`: TLS-ALPN-01 while `server.https_addr` is empty (HTTP-01 orders before HTTPS is on) |
| `acme.http_off` | | `challenge`: HTTP-01 without the HTTP listener |
| `acme.off` | | `409 conflict`: renewing while ACME is off |
| `acme.renew_backoff` | | `409 conflict`: renewing while the pause after a failed attempt runs |
| `acme.renew_too_soon` | | `409 conflict`: renewing a certificate younger than a third of its lifetime that matches the settings |
| `acme.directory_unreachable` | `detail` | the directory (or the CA during an order) cannot be reached |
| `acme.directory_invalid` | `detail` | the address does not answer as an ACME directory |
| `acme.http_port` | `port` | warning of a test: HTTP-01 connects to port 80, the HTTP listener is on `port` |
| `acme.https_port` | `port` | warning of a test: TLS-ALPN-01 connects to port 443, the HTTPS listener is on `port` |
| `acme.https_later` | | warning of a test: HTTPS is off; the certificate is ordered and stored, and served once `server.https_addr` is set |
| `acme.account_failed` | `detail` | the CA refused to register or update the account |
| `acme.order_failed` | `detail` | the CA refused the order |
| `acme.challenge_unsupported` | `challenge`, `detail` | the CA does not offer the chosen challenge |
| `acme.validation_failed` | `detail`, `domain` (when known) | the CA could not validate a name |
| `acme.rate_limited` | `detail` | the CA's rate limit; the next attempt follows the backoff |
| `acme.certificate_failed` | `detail` | finalizing, downloading, reading or serving the certificate failed |
| `acme.store_failed` | `detail` | in `status.storeError`: the issued certificate is served but could not be stored; storing is retried after a pause, renewal goes on as usual |
| `acme.challenge_not_shared` | `detail` | several servers on one database: the challenge answer could not be written to the database for the other servers |
| `acme.needed_for_https` | | `enabled`: turning ACME off while `server.https_addr` is set without certificate files; the next start would refuse HTTPS |

## Not here yet

- Continuing document results with `cursor`; Elasticsearch date math index names; HTTP JSON
  methods other than GET.
