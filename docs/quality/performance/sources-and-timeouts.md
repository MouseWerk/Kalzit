# Slow sources and timeouts: Jira and the other HTTP API sources

Audit of 2026-12-11 on `origin/main` at `c091cd26b`; file:line references are on that commit.
Why some data sources, Jira first, load slowly, why the UI lags while they do, and where the
timeout errors come from. An audit only: nothing is fixed here. Fixes follow as their own pull
requests, and each finding is then marked fixed (with the commit) or not fixed (with the reason or
the release it moves to).

Measured where it could be: `server/src/datasources/jira/perf_tests.rs` runs the real Jira source
against a stub on 127.0.0.1 that answers like Jira Cloud (`/rest/api/3/search/jql`, token pages)
or Data Center (`/rest/api/2/search`, `startAt`) after a fixed 250 ms per request, the low end of
what a mid-sized Cloud site takes for one search page. The tests are ignored by default:

```
cargo test --lib datasources::jira::perf_tests -- --ignored --nocapture --test-threads=1
```

| Id | Area | Severity | Status |
|---|---|---|---|
| PERF-J1 | Jira reads pages of 100 issues one after another | major | not fixed (proposed) |
| PERF-T1 | One timeout for queueing and running; the error says nothing useful | major | not fixed (proposed) |
| PERF-U1 | Six panel requests at once for the whole UI: slow panels hold up fast ones | major | not fixed (proposed) |
| PERF-U2 | Auto refresh cancels and restarts a query that is still running | major | not fixed (proposed) |
| PERF-C1 | HTTP API sources start without the query cache and nothing joins equal queries in flight | major | not fixed (proposed) |
| PERF-U3 | Every variable change reruns every panel, also those that do not use it | minor | not fixed (proposed) |
| PERF-J2 | Jira worklogs: one more request per issue, one issue after another | minor | not fixed (proposed) |
| PERF-J3 | Jira 429: no shared back-off per source; HTTP-date `Retry-After` ignored | minor | not fixed (proposed) |
| PERF-H1 | Outbound HTTP without gzip (and without HTTP/2) | minor | not fixed (proposed) |
| PERF-Z1 | Zabbix: "latest" is one `history.get` per item in a row; long ranges read raw history | minor | not fixed (proposed) |
| PERF-H2 | Prometheus, Loki and other HTTP backends are not told the deadline | minor | not fixed (proposed) |
| PERF-C2 | Every source connection is rebuilt every 10 minutes, with its caches | minor | not fixed (proposed) |
| PERF-H3 | With a network profile every request does its own DNS lookup | polish | not fixed (proposed) |
| PERF-U4 | Large answers are sent uncompressed and parsed on the UI's main thread | polish | not fixed (proposed) |

## Summary

**Why Jira is slow.** Every Jira query is a chain of requests that run strictly one after another:
`/myself` and `/field` (each once per connection), then search pages of 100 issues. A table panel
with the default limit of 1,000 issues is 10 search requests in a row; a time series reads every
matching issue (up to 10,000) to count them, which is up to 100 requests in a row. At 250 ms per
request that is 3.8 s for the table and 28.1 s for a 10,000-issue series, 2 s under the 30 s limit; at
350 ms per page the series times out (PERF-J1). Data Center could fetch its pages concurrently and in pages of 1,000: the same 10,000
issues then take 2.9 s instead of 28.1 s. Worklogs add one more request per busy issue, again in a row
(PERF-J2). Nothing is cached for Jira by default, and two panels with the same query, or one panel
refreshed twice, ask Jira again (PERF-C1).

**Where the timeouts come from.** The default query limit is 30 s
(`datasources.query_timeout_secs`), and it is the only one that fires in practice: the HTTP
clients of all HTTP sources have 3600 s, the connect timeout is 10 s, Kalzit's own request timeout
(120 s) does not apply to query routes, and the reverse proxy guide asks for 600 s. The 30 s also
cover the wait for a query slot, the 429 waits Jira asks for and every page; when they run out, the
work done so far is thrown away and the panel says "the query took too long ... shorter time
range", which for a JQL without a time condition changes nothing (PERF-T1). Six panels hitting one
Jira site at once run into its rate limit together and each waits on its own (PERF-J3).

**Why the UI lags.** The UI sends at most six panel requests at a time, for all panels and all
sources together (PERF-U1). Six slow Jira panels take all six places for up to 30 s; a fast
PostgreSQL panel below them waits in the queue that whole time. An auto refresh shorter than a
query cancels it and starts it again, so a slow panel never finishes and its source gets the same
request over and over (PERF-U2). Changing any variable reruns every panel (PERF-U3). Big frames
are parsed in one piece on the main thread (PERF-U4), a smaller share of the lag.

Checked and not a cause: see "Checked without findings" at the end.

## PERF-J1 Jira reads pages of 100 issues, one after another

- **Where:** `server/src/datasources/jira.rs:78` (`const PAGE: usize = 100`), `:606-639`
  (`search`, a `loop` that awaits each page before asking for the next), `:870-890` (time series:
  `search(..., MAX_SERIES_ISSUES = 10_000)` with only `created` and `resolutiondate`), `:528-534`
  (`run_query`: `tz`, then `fields`, then the search, each awaited in turn);
  `server/src/datasources/jira/api.rs:538-550` (`search_body`).
- **Severity:** major. Jira is the source the owner names; every Jira panel pays it.
- **Measured** (`perf_j1_sequential_pages_of_100`, 250 ms per request):

  | Query | Requests (searches) | Wall time | Outcome |
  |---|---|---|---|
  | Cloud, table, default limit 1,000 | 12 (10) | 3.8 s | ok |
  | Data Center, table, default limit 1,000 | 12 (10) | 3.8 s | ok |
  | Cloud, time series, 5,000 issues | 51 (50) | 14.5 s | ok |
  | Cloud, time series, 10,000 issues | 101 (100) | 28.1 s | ok, 1.9 s to spare |
  | Cloud, time series, 10,000 issues, 350 ms per page | 80 (78) | 30.0 s | `query.timeout`; 78 of 100 pages read and discarded |

  Wall time is the number of requests times the latency: nothing overlaps. Two of the twelve
  requests (`/myself`, `/field`) are paid once per connection (PERF-C2).

  The fields asked for are already narrow (the panel's fields, default five; no `*all`, no
  `expand`, no changelog), so the time is the number of round trips, not the size.
- **Problem:** pages are fetched strictly in order, and they are small. Cloud's token paging
  (`nextPageToken`) can only go in order, but it answers larger pages when few fields are asked
  for: Atlassian documents up to 5,000 per page for `id`/`key` only, and the time series asks for
  two date fields. Data Center pages by `startAt`, answers `total` on the first page, and allows
  1,000 per page by default (`jira.search.views.default.max`), so after the first page every other
  page could be asked for at once. `tz` and `fields` are independent of each other and of the
  first search page, yet run before it. The time series reads every issue only to count them per
  bucket.
- **Proposed fix:**
  1. Page size per use: ask for 1,000 when the query needs at most a few small fields (time
     series, worklogs, links, events), and follow whatever the site answers (it may return fewer;
     the cursor already handles that). Keep 100 for wide tables.
  2. Data Center: after the first page, fetch the rest concurrently (4 at a time through the
     per-source gate of PERF-J3), in order of `startAt`, stopping at the limit.
  3. Ask for `tz`, `fields` and the first search page at the same time.
  4. Time series on Cloud: when the series match more than a few thousand issues, count per
     bucket with `/search/approximate-count` (one request per bucket, concurrently through the
     gate) instead of reading every issue; keep reading issues for small results, where it is
     exact.
  Measured with the model in `perf_j1_proposed_data_center_pages` (Data Center, pages of
  1,000, the first alone, then 4 at a time): 1,000 issues in 0.7 s with 1 search (was 3.8 s,
  10); 10,000 issues in 2.9 s with 10 searches (was 28.1 s, 100), about ten times faster. Cloud
  gains the page size part only (1 request instead of 10 per 1,000 issues where the site
  answers large pages).
- **Status:** not fixed (proposed).

## PERF-T1 One timeout for queueing and running, and an error that does not help

- **Where:** `server/src/datasources/mod.rs:2475-2508` (`execute`: "Waiting for a free slot counts
  against the query's own timeout"; the outer `tokio::time::timeout(timeout, ...)`),
  `:1711-1729` (`slots`: 8 per person, `MAX_PARALLEL_QUERIES_PER_USER` at `:1388`, and
  `datasources.max_parallel_queries` = 64 for the server), `:440-451` and `:486`
  (`SourceError::Timeout`: "the query took longer than N seconds", `query.timeout`);
  `server/src/datasources/jira.rs:404-412` (a second timeout of the same length inside the
  plugin) and `:528-575` (`run_notices`: requests and 429 waits, only on success);
  `server/src/settings.rs:72-76` (default 30 s); `ui/src/i18n/en/start/core.json:76`
  (`errors.query_timeout`: "Narrow it down, for example with a shorter time range").
- **Severity:** major. This is the timeout people see.
- **Measured / estimated:** the timeline of one query is: wait for a slot, then the source's own
  work (for Jira: every page plus every 429 wait), all under one 30 s budget started before the
  slot wait. The plugin's inner timeout starts later than the outer one and so never fires when
  there was any wait; the outer one fires first and returns only the code. A 10,000-issue time
  series at 250 ms per page times out after 30 s with "query.timeout" and nothing else
  (`perf_j1_sequential_pages_of_100`, last line: 78 of 100 pages read at 350 ms per page); the pages it read are lost.
- **Timeout chain** (which fires first):

  | Layer | Where | Value | Fires first? |
  |---|---|---|---|
  | UI fetch | `ui/src/api/client.ts` | none | no |
  | UI panel queue (PERF-U1) | `ui/src/features/dashboards/queryQueue.ts:9` | no limit on waiting | no, but adds wait |
  | Reverse proxy | `docs/guide/reverse-proxy.md:84` | 600 s recommended | no, when set up as documented |
  | Kalzit route timeout | `server/src/http_limits.rs:59` | 120 s, off for query routes (`long_running`) | no |
  | Query slot wait | `server/src/datasources/mod.rs:2476` | counts against the query limit | part of it |
  | Query limit | `datasources.query_timeout_secs` / source `queryTimeoutSecs` | 30 s default | **yes** |
  | Plugin's own limit (Jira, Zabbix) | `jira.rs:409`, `zabbix.rs:147` | same value, started later | never before the outer one |
  | Jira 429 wait | `jira/api.rs:481-494` | `Retry-After`, refused when longer than what is left | inside the limit |
  | HTTP client | `CLIENT_TIMEOUT` in every HTTP source | 3600 s | no |
  | Connect | `server/src/http.rs:27` | 10 s (or the profile's) | only for dead hosts |
  | Kalzit's own database pool | `server/src/db.rs:427` | sqlx default acquire 30 s; settings are cached (`settings.rs:2403`) | not seen |

- **Problem:** the person cannot tell whether the query waited for a slot, waited for Jira's rate
  limit, or did 100 requests; the advice to shorten the time range is wrong for most Jira, Zabbix
  item and trace queries; and partial progress is discarded.
- **Proposed fix:**
  1. Start a query's clock when it gets its slot; give the slot wait its own bound (the same
     limit, reported as `query.queued` when it runs out: "too many queries at once").
  2. Pass the remaining time to the plugin (`Limits::timeout` = what is left) and drop the second
     `tokio::time::timeout` in Jira and Zabbix, so there is one deadline.
  3. On timeout, keep what the source reported so far: Jira's `requests`, `waited` and pages read,
     as params of `query.timeout` (`Detail::with`), and show them: "Jira: 92 requests in 30 s, 0 s
     waiting for Jira's rate limit". The text names the source's own levers (limit, fields, JQL;
     for Jira "raise the time limit of this source or lower its issue limit").
  4. Kind-aware advice in `errors.query_timeout`: time range only for kinds whose queries are
     bound by it.
- **Status:** not fixed (proposed).

## PERF-U1 Six panel requests at once for the whole UI

- **Where:** `ui/src/features/dashboards/queryQueue.ts:9` (`PANEL_QUERY_CONCURRENCY = 6`), `:74`
  (`panelQueries`, one limiter for every panel of every source), used in
  `ui/src/features/dashboards/usePanelResults.ts:116`.
- **Severity:** major. This is the lag people describe.
- **Estimated impact:** a dashboard with six Jira panels of 10 s each and six PostgreSQL panels of
  50 ms: the PostgreSQL panels, if they come later in the grid, appear after 10 s instead of at
  once. With slow Jira panels at 30 s (timeouts) everything below them waits 30 s. The queue is
  first in, first out, so the order of panels on the grid decides who waits.
- **Problem:** the limit exists for the browser's six HTTP/1.1 connections, which is right, but it
  is one lane for all sources. The server already bounds queries per person (8) and per server.
- **Proposed fix:** a fair limiter: at most two running per data source (by the panel's sources),
  the other places go to panels of other sources first; keep six in total over HTTP/1.1. When the
  server is reached over HTTP/2 (TLS with ALPN, which the server supports, `http_limits.rs:64`),
  raise the total to the server's per-person limit (8). Unit test: six slow and six fast tasks
  on two sources, the fast ones finish first.
- **Status:** not fixed (proposed).

## PERF-U2 Auto refresh cancels and restarts a query that is still running

- **Where:** `ui/src/features/dashboards/DashboardPage.tsx:1041-1066` (the refresh timer bumps
  `run` every interval, whatever is still running), `usePanelResults.ts:229-242` (`run` and the
  range are in the query key), TanStack Query v5 cancels a query whose last observer leaves when
  its `signal` was used (it is: `runPanelQuery(..., signal)`).
- **Severity:** major for slow sources with auto refresh.
- **Estimated impact:** a 10 s refresh (the smallest offered, `refresh.ts:5`) on a Jira panel that
  takes 15 s: each refresh aborts the running request (the server drops the query and its Jira
  requests) and starts a new one, so the panel never shows a result and Jira gets the first pages
  of the same search every 10 s, until a timeout-free run happens to fit. The live mode on the
  server (`server/src/live.rs:854-866`) does not have this: it waits for a run to end.
- **Proposed fix:** a refresh skips a panel whose previous run is still in flight (or the timer
  waits for all panels before it counts the next interval), and the panel shows "refresh skipped,
  last run still running" in its status; optionally warn in the refresh menu when the interval
  is shorter than the dashboard's slowest last run.
- **Status:** not fixed (proposed).

## PERF-C1 HTTP API sources start without the query cache; equal queries in flight are not joined

- **Where:** `server/src/datasources/cache.rs:64-82` (`enabled_by_default`: Jira, Zabbix,
  Prometheus, Loki, Tempo, Jaeger, Graphite, InfluxDB and the JSON/HTTP sources are not in the
  list); `server/src/datasources/mod.rs:2395-2415` (a hit is served, a miss runs; nothing waits
  for a run of the same key already in flight).
- **Severity:** major for Jira (every request counts against the site's rate limit), minor for the
  others.
- **Estimated impact:** opening a dashboard, refreshing it, going back to it, a second person or a
  second tab: each runs every Jira query again in full (10 to 100 requests each, PERF-J1). Two
  panels with the same JQL (a common pattern: a table and a stat) run it twice at the same time.
- **Problem:** the cache defaults were chosen so "a dashboard of live values never shows an older
  one" (`cache.rs:60-63`); Jira issues change at the pace of people, not of metrics, and its API
  is rate limited.
- **Proposed fix:**
  1. Single flight in the server: a run whose cache key equals one in flight waits for that run's
     answer instead of starting its own (the key already holds the caller's rights,
     `cache.rs:1-30`, so nothing crosses people). Applies with the cache on or off.
  2. Jira (and Zabbix item lists) on by default with a short TTL (60 s); the source form already
     lets an admin change it. Owner decision: the board for the defaults.
- **Status:** not fixed (proposed); the default needs an owner decision.

## PERF-U3 Every variable change reruns every panel

- **Where:** `ui/src/features/dashboards/model.ts:496-509` (`storedQueryVariables`: every
  dashboard variable, used or not), part of the query key at `usePanelResults.ts:229-242`; the
  time range is in every key as well.
- **Severity:** minor (major on dashboards with many Jira panels and several variables).
- **Estimated impact:** a dashboard with a `$team` variable used by two of ten panels: changing it
  reruns all ten, eight of them for nothing; with Jira panels that is 80 or more extra Jira
  requests per change. A Jira table whose JQL does not use the time range reruns on every range
  change too.
- **Proposed fix:** key (and send) only the variables a panel's targets and steps use (the
  dependency graph exists already, `features/dashboards/dependencies.ts`), and leave the range out
  of the key for targets that do not use it (the server already knows which kinds bind the range;
  for Jira, a JQL without `$__timeFilter`/range macros).
- **Status:** not fixed (proposed).

## PERF-J2 Jira worklogs: one more request per issue, one issue after another

- **Where:** `server/src/datasources/jira.rs:1059-1100` (`worklogs`: for each issue whose embedded
  worklog list is cut (more than 20 entries), a `loop` over `Endpoint::Worklogs` pages, awaited
  in turn).
- **Severity:** minor.
- **Measured** (`perf_j2_worklogs_one_issue_at_a_time`, 200 issues with 45 worklogs each):
  115 requests (2 searches, 112 worklog pages), 31.2 s. The source stops at its 5,000 entries
  (112 issues of 45), so the panel exceeds the default 30 s limit even on a fast site; the test
  ran with 120 s.
- **Proposed fix:** fetch the issues' worklog pages concurrently through the per-source gate
  (PERF-J3, 4 at a time), with `maxResults` 5000 per page; on Cloud, for large sets, use
  `/worklog/updated?since=` plus `/worklog/list` (1,000 ids per request).
- **Status:** not fixed (proposed).

## PERF-J3 Jira 429: no shared back-off per source

- **Where:** `server/src/datasources/jira/api.rs:429-506` (`send`: each query sleeps on its own
  `Retry-After`, up to 5 tries), `:510-514` (`retry_after` reads seconds only; an HTTP date falls
  back to 5 s, `:43`).
- **Severity:** minor (major on Cloud sites with many dashboards).
- **Measured** (`perf_j3_panels_share_no_rate_limit`, six panels of 1,000 issues on one source, a
  site that allows 10 requests a second, 50 ms per request): 103 requests, of which 36 were
  answered 429 (35 %), 9.7 s; all six finished only because each waited out its own 1 s
  `Retry-After` up to five times. With more panels or a stricter site the five tries run out
  and the panel fails with `jira.rate_limited`.
- **Problem:** when Jira answers 429 to one query, the other queries on the same source keep
  sending, get 429 too, and each waits on its own; the limit is shared, the back-off is not.
- **Proposed fix:** one gate per source in `Shared`: at most 4 requests in flight (a semaphore),
  and a shared "not before" instant that a 429 moves forward; every request waits for both. Parse
  `Retry-After` as seconds or HTTP date. The same gate serves PERF-J1 and PERF-J2.
- **Status:** not fixed (proposed).

## PERF-H1 Outbound HTTP without gzip and without HTTP/2

- **Where:** `server/Cargo.toml:64` (`reqwest`, `default-features = false`, features
  `rustls-no-provider` and `socks` only; `cargo tree -e features -i reqwest` shows no `gzip` and
  no `http2` from any other crate), used by every HTTP source through `server/src/http.rs:323`.
- **Severity:** minor; larger on slow links (VPN, Cloud from a far region).
- **Measured** (`perf_j1_sequential_pages_of_100`, search answers of the stub, which mirror Cloud's
  v3 shape): 1,275 KB per 1,000 issues of the default table, 43 KB gzipped; 2,581 KB for the
  two date fields of 10,000 issues, 228 KB gzipped. The stub's issues are more alike than real
  ones, so real answers compress less, typically 8 to 15 times for Jira JSON. Elasticsearch, Prometheus range queries and Loki answers compress
  similarly (repetitive JSON).
- **Problem:** Kalzit sends no `Accept-Encoding`, so every source answers uncompressed.
- **Proposed fix:** turn on reqwest's `gzip` (and `http2`) features. The response budget already
  counts the bytes read (`http::read_counted`), which are then the decompressed ones, so a
  compression bomb stays bounded. Needs the security audit run (Cargo.lock change).
- **Status:** not fixed (proposed).

## PERF-Z1 Zabbix: "latest" is one request per item; long ranges read raw history

- **Where:** `server/src/datasources/zabbix.rs:350-365` (`run`: with `latest`, one `history.get`
  per item, up to `MAX_ITEMS` = 100, awaited in turn), `:308-330` (`history_params`: raw history,
  ascending, `limit` = row limit + 1 across all items), `zabbix/rpc.rs:28` (`READ_METHODS`
  without `trend.get`).
- **Severity:** minor.
- **Estimated impact:** a "latest value" panel over 100 items is 101 requests in a row; at 100 ms
  each, 10 s. A 30-day panel over 50 items of 60 s interval asks for 2.2 million rows; the row
  limit (100,000 by default) cuts them in ascending order, so the newest days are the part left
  out, after Zabbix read them all.
- **Proposed fix:** take the latest value from `item.get` (`lastvalue`, `lastclock`: one request
  for all items); for ranges longer than Zabbix's history period or above `maxDataPoints`, read
  `trend.get` (read-only, add it to `READ_METHODS`); sort descending when cutting, so the newest
  rows stay.
- **Status:** not fixed (proposed).

## PERF-H2 HTTP backends are not told the deadline

- **Where:** `server/src/datasources/prometheus.rs:262-270` (`query_range` without `timeout`),
  likewise `loki.rs`, `influxdb.rs`, `graphite.rs`; Elasticsearch passes it
  (`elasticsearch.rs:889`) and the warehouses cancel their statements (`warehouse.rs:175-205`).
- **Severity:** minor.
- **Estimated impact:** a Prometheus query Kalzit gave up on after 30 s keeps running in Prometheus
  up to its own limit (2 min by default), and with PERF-U2 a new copy starts every refresh: the
  backend gets slower for everyone, so the next queries time out too.
- **Proposed fix:** send the remaining time as the backend's own timeout parameter where it has
  one (Prometheus and Loki `timeout`, InfluxDB `timeout` for Flux via the HTTP header, Graphite
  none). Small and local per kind.
- **Status:** not fixed (proposed).

## PERF-C2 Source connections are rebuilt every 10 minutes, with their caches

- **Where:** `server/src/datasources/mod.rs:1405` (`CONNECTION_REFRESH` = 10 min) and
  `:1791-1835` (`connection`: a new `Connection`, so a new HTTP client and a new plugin `Shared`);
  `jira.rs:80` (`SCHEMA_TTL` = 10 min, never reached), `:297-332` (`tz`, `fields`).
- **Severity:** minor.
- **Estimated impact:** every 10 minutes the first Jira query pays a new TLS handshake plus
  `/myself` and `/field` (on large Cloud sites `/field` is several MB and takes seconds), and the
  fields lock (`jira.rs:309`) makes every other panel on that source wait for it.
- **Problem:** the refresh exists so a host name is resolved and checked again (`:1404`); the HTTP
  sources resolve and check every connection in their resolver anyway (`http.rs:251-279`).
- **Proposed fix:** for the HTTP kinds, keep the connection while settings, policy and profile are
  the same (the refresh only for socket kinds that pin an address), and read `fields` without
  holding the lock across the request (serve the old list while a new one loads).
- **Status:** not fixed (proposed).

## PERF-H3 With a network profile every request does its own DNS lookup

- **Where:** `server/src/http.rs:561` (`check_url`: with an outbound proxy that does not resolve
  names, `policy.resolve_all` for every request), `server/src/datasources/targets.rs:317-336`
  (`tokio::net::lookup_host`, no cache).
- **Severity:** polish.
- **Estimated impact:** one system lookup per Jira page (10 to 100 per query); a few ms on a good
  resolver, more on a slow corporate one.
- **Proposed fix:** remember the checked addresses per host for a short time (30 s, the same rule
  set), as the connection pool already reuses the connection.
- **Status:** not fixed (proposed).

## PERF-U4 Large answers: uncompressed and parsed on the main thread

- **Where:** `server/Cargo.toml:130` (`tower-http` without `compression-*`, no compression layer
  in the router; a reverse proxy may add it); `ui/src/api/client.ts:410-424` (`response.text()`,
  then `JSON.parse` of the whole answer on the main thread).
- **Severity:** polish.
- **Estimated impact:** a 10,000-row Jira table is a few MB of JSON: about 5 to 10 times more on
  the wire than needed without a proxy that compresses, and 50 to 150 ms of parsing in which the
  page does not respond, per panel.
- **Proposed fix:** a compression layer for JSON answers (gzip, not for streams that must flush
  per line, which already stream); parsing large answers (above 1 MB) in a worker, as the graph
  layouts already do (`ui/src/panels/graph/layout.worker.ts`).
- **Status:** not fixed (proposed).

## Checked without findings

- **TanStack Query settings:** `refetchOnWindowFocus` is off (`ui/src/app/app.tsx:86`); panel
  queries retry only `busy` answers, never a timeout (`ui/src/api/retry.ts:34-53`), so there is
  no retry storm; `staleTime` is infinite per range and run (`usePanelResults.ts:96`).
- **Kalzit's own database pool:** settings, which every query reads several times, are cached
  (`server/src/settings.rs:2403`); the own PostgreSQL pool keeps its connections alive since
  #603. No query waits on it in normal use.
- **Connection reuse:** each source builds its HTTP client once per connection
  (`Connection::shared`, `mod.rs:795`), and reqwest keeps its connections, also through a
  network profile; no client per request (the JSON API helper too, `json_api.rs:73-98`).
- **Tempo and Jaeger:** one request per search or trace; the Jaeger schema reads 4 at a time.
- **Warehouses:** statements are cancelled in the warehouse when Kalzit stops waiting.
- **Reverse proxy timeouts:** documented with 600 s (`docs/guide/reverse-proxy.md:84`), above the
  largest query limit people usually set; a proxy left at nginx's 60 s would cut queries with a
  limit above 60 s, which the guide already covers.
- **CI logs and `flaky.log`:** the six timeout entries in `C:/Users/klein/kz-ci/flaky.log` are all
  Vitest waits under CPU load (test harness), none is a query timeout; no `query_timeout` or Jira
  error appears in `C:/Users/klein/kz-ci/logs/`. Production timeouts are not visible there, so the
  findings above rest on the code and the measurements.

## Fix plan

Separate pull requests, in this order (sizes are lines of change including tests):

1. `fix/jira-paging-and-gate` (PERF-J1, PERF-J3, PERF-J2): per-source request gate with shared
   429 back-off, larger pages, concurrent Data Center pages, concurrent `tz`/`fields`/first page,
   concurrent worklogs; the perf tests turn their assertions around. M, about 400.
2. `fix/query-timeout-budget` (PERF-T1): clock starts at the slot, one deadline passed down, what
   ran kept in the timeout error, kind-aware texts (de/en). M, about 300.
3. `ux/panel-queue-fairness` (PERF-U1, PERF-U2): per-source lanes in the limiter, refresh skips
   panels still running. S-M, about 200.
4. `feat/query-single-flight` (PERF-C1): join equal queries in flight; Jira cache default after an
   owner decision. M, about 300.
5. `ux/panel-variable-deps` (PERF-U3): only used variables and the range only where used. M,
   about 250.
6. `fix/http-gzip` (PERF-H1, PERF-U4 first half): reqwest `gzip` and `http2`, a compression layer
   for JSON answers. S, about 80, plus the audit.
7. `fix/zabbix-latest-and-trends` (PERF-Z1). M, about 250.
8. `fix/backend-deadlines` (PERF-H2). S, about 100.
9. `fix/connection-refresh-http` (PERF-C2, PERF-H3). S, about 150.
10. `ux/parse-large-answers-in-worker` (PERF-U4 second half). M, about 250.
