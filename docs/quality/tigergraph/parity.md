# TigerGraph parity with Neo4j and Memgraph

Owner decision 2026-12-06: TigerGraph is fully supported in 0.8.5, at parity with Neo4j and
Memgraph for every graph feature in the UI and the server. This file lists every place where a
graph feature depends on the source kind, found by searching `ui/src` and `server/src` for
`canExplore`, `"neo4j"`, `"memgraph"`, `CYPHER_KINDS`, `familyOf`, `dialectOf`, `libraryOf`,
`EXPLORABLE`, `explorations::KINDS`, the capability tables and the docs (audit of 2026-12-06 on
`origin/main` at `814631b6`).

Rules that bound every fix (CLAUDE.md): data sources stay read-only, nothing is written back;
the only thing Kalzit installs in TigerGraph is its own shipped, reviewed, read-only `kalzit_...`
queries through the separate, audited install access (board Graph083, D16). Where TigerGraph has
no counterpart, the row says what the honest counterpart is, or "not applicable" and why.

Status: **works**, **partly** or **missing**, for Neo4j/Memgraph and for TigerGraph.

| Id | Feature | Neo4j/Memgraph | TigerGraph | Status |
|---|---|---|---|---|
| TG-1 | Explorer: load neighbours, count, load more | works | missing in the UI | fixed in #519 |
| TG-2 | Explorer: say which edge types cannot be followed | n/a | missing in the UI | fixed in #519 |
| TG-3 | Explorer: pins from an earlier visit fetched by id | works | missing in the UI | fixed in #519 |
| TG-4 | Explorer: "Open as a query in Explore" | works | missing | not fixed, follow-up |
| TG-5 | Saved explorations (save, replay steps, links, snapshots) | works | missing | not fixed, follow-up |
| TG-6 | Communities in the database above the browser's limit | works | missing | not fixed, approved 2026-12-06, follow-up |
| TG-7 | Algorithm steps in the database's library | works | partly | (a) fixed in #520; (b) not fixed, approved 2026-12-06, follow-up |
| TG-8 | Graph steps pushed into the query | works | partly | not fixed, follow-up |
| TG-9 | Query plan tab | works | not applicable | no change |
| TG-10 | Pattern builder and search templates from patterns | works | works | no change |
| TG-11 | Search templates from a typed query text | works | partly | not fixed, follow-up |
| TG-12 | Graph schema tab and schema-aware completion | works | works | no change |
| TG-13 | Explore start guide, help guides, cheat sheets | works | works | no change |
| TG-14 | AI drafting and explaining | works | works | no change |
| TG-15 | Shape-generic features (panels, time bar, filters, style, export, data links, variables, alerts, snapshots of panels, query cache) | works | works | no change |
| TG-16 | Docs: explorer described as unavailable for TigerGraph | n/a | wrong text | fixed in #519 |

## TG-1 Explorer: load neighbours, count, load more

- **Where:** `ui/src/panels/graph/adapter.ts` (`canExplore`, `expandQuery`, `countQuery`),
  `ui/src/panels/graph/useExplorer.ts`, `ui/src/panels/graph/GraphPanel.tsx`.
- **Problem:** the server writes the GSQL for a vertex's neighbours from the schema
  (`{"explore": {"op": "neighbours" | "count" | "nodes"}}`,
  `server/src/datasources/tigergraph/explore.rs`), but `canExplore` allowed only Neo4j and
  Memgraph, so the panel said "The explorer is not available for TigerGraph sources."
- **Fix:** `canExplore` includes TigerGraph; its steps go to the server as `explore` forms with
  the edge types, direction, limit and skip of the step. Rights stay on the server
  (`datasources:query`, the source's reading user); the UI offers the explorer only with query
  access.
- **Status:** fixed in #519 (`fix/tigergraph-explorer-ui`).

## TG-2 Explorer: say which edge types cannot be followed

- **Where:** `ui/src/panels/graph/model.ts` (notices), `ui/src/i18n/*/datasources.json`
  (`datasources.reason.tigergraph.explore_no_reverse_edge`).
- **Problem:** a directed edge type without a reverse edge type cannot be followed against its
  direction; the server says so in an info notice, which the UI did not show for steps.
- **Fix:** the notice shows in the panel's quiet notice list; notices of several steps merge
  into one line naming every such edge type once, with the hint to create the edge type
  `WITH REVERSE_EDGE`.
- **Status:** fixed in #519 (`fix/tigergraph-explorer-ui`).

## TG-3 Explorer: pins from an earlier visit fetched by id

- **Where:** `ui/src/panels/graph/adapter.ts` (`nodesQuery`).
- **Fix:** TigerGraph uses the `nodes` form with the `Type:id` ids (at most 1,000). The server
  answers the vertices it still has: ids of a type the schema no longer has are left out, ids the
  graph no longer holds are skipped by `to_vertex_set`, each with a notice that counts them
  (`server/src/datasources/tigergraph/explore.rs`), so one stale pin does not drop the others.
- **Status:** fixed in #519 (`fix/tigergraph-explorer-ui`).

## TG-4 Explorer: "Open as a query in Explore"

- **Where:** `ui/src/panels/graph/adapter.ts` (`explorationQuery`), `GraphPanel.tsx`
  (`openQuery`, the node menu's "open").
- **Problem:** the Cypher kinds write the shown nodes as a Cypher query for Explore's editor.
  TigerGraph's step GSQL is written by the server; the UI has no text to open, so the action
  stays hidden (also the "too many nodes for a query" note).
- **Proposed fix:** the server renders the `nodes` form (`edges: true`) as interpreted GSQL text
  with the vertex ids as literals of typed set parameters it declares, through a small
  `explore` "text" answer, and Explore opens that GSQL read-only checked like any query. Area
  `feat/tigergraph-parity-explorations`.
- **Status:** not fixed, follow-up PR.

## TG-5 Saved explorations (save, replay steps, public links, snapshots)

- **Where:** `server/src/explorations.rs` (`KINDS`, `step_query`), `server/src/routes/explorations.rs`
  (`step_kind`, `exploration.kind`), `ui/src/features/explore/ExplorePage.tsx` (`EXPLORABLE`).
- **Problem:** stored steps are fixed Cypher queries; a TigerGraph source answers
  `422 exploration.kind`, and Explore does not offer to save the explorer's steps.
- **Proposed fix:** `step_query` for TigerGraph sends the `explore` forms (find by `nodes`,
  `neighbours`, `count`); TigerGraph's primary ids are stable, so the key per type is the vertex
  id (no warning about internal ids as for Neo4j). Then `KINDS` and `EXPLORABLE` include
  TigerGraph, and public exploration links and snapshots follow. Area
  `feat/tigergraph-parity-explorations`.
- **Status:** not fixed, follow-up PR.

## TG-6 Communities in the database above the browser's limit

- **Where:** `ui/src/panels/graph/adapter.ts` (`communitiesQuery`), the `communities` form in
  `server/src/datasources/neo4j.rs` (GDS Louvain, MAGE community detection).
- **Problem:** below the browser's limit communities are computed in the browser for every
  kind; above it Neo4j and Memgraph ask their library, TigerGraph has no such form.
- **Proposed fix:** a shipped, read-only `kalzit_louvain` query installed through the install
  access (D16) and a `communities` form for TigerGraph. This adds a query to the shipped set;
  the owner approved that on 2026-12-06 under the unchanged D16 rules.
- **Status:** not fixed, follow-up PR `feat/tigergraph-parity-installed-algorithms`.

## TG-7 Algorithm steps in the database's library

- **Where:** `server/src/analysis/algo/library.rs` (TigerGraph: PageRank, weakly connected
  components, core numbers, triangles, reachability through `kalzit_*`),
  `ui/src/analysis/algoSteps.ts` (`Library`, `libraryOf`, `LIBRARY_NAMES`, `plannedPlace`).
- **Problem:** (a) the UI catalog does not know TigerGraph's library, so before a run it says
  every step computes on the Kalzit server, although five run in TigerGraph when Kalzit's
  queries are installed; the place after the run is right (from the server). (b) GDS and MAGE run
  more algorithms (betweenness, closeness, Louvain, label propagation, shortest paths,
  similarity, ...); on TigerGraph these run on the Kalzit server with their reason, with equal
  results.
- **Proposed fix:** (a) add TigerGraph to the catalog's libraries for the five steps, named
  "TigerGraph (kalzit_*)", in `feat/tigergraph-parity-algorithms`. (b) further
  shipped read-only `kalzit_*` queries for every step the catalog runs in GDS or MAGE, each
  reviewed GSQL in the D16 set, with results tested equal to the server's (owner approval
  2026-12-06, D16 rules unchanged).
- **Status:** (a) fixed in #520 (`feat/tigergraph-parity-algorithms`); (b) not fixed,
  follow-up PR `feat/tigergraph-parity-installed-algorithms`.
- **Follow-up (review of #520):** before a run the step card plans "Runs in TigerGraph
  (kalzit_*)" whether or not the queries are installed (install access is off by default), as it
  does for GDS and MAGE; the place after the run is the server's. The status route
  `GET .../datasources/{id}/tigergraph/algorithms` says per query whether it is installed
  (`current`, `present`); the steps editor knows only the source kind today. Planning "database"
  only for installed queries moves to `feat/tigergraph-parity-installed-algorithms`, which works
  with that status anyway.

## TG-8 Graph steps pushed into the query

- **Where:** `server/src/analysis/pushdown.rs` (Cypher: count labels, count edge types, degree
  distribution, top degree, shared neighbours), `server/src/datasources/tigergraph/pushdown.rs`
  (count labels only, for interpreted queries that print only vertex sets).
- **Problem:** on TigerGraph only counting vertex types runs in the database; the other four
  steps run on the server over what fits the node limit.
- **Proposed fix:** GSQL rewrites for vertex-set-only interpreted queries: count edge types and
  degree distribution and top degree through `outdegree()` per edge type over the printed sets
  (accumulators of the run only, `PRINT` only), shared neighbours where the query names the
  types. Area `feat/tigergraph-parity-pushdown`.
- **Status:** not fixed, follow-up PR.

## TG-9 Query plan tab

- **Where:** `server/src/datasources/plan.rs`, `ui/src/features/graphPatterns/PlanView.tsx`.
- **Not applicable:** TigerGraph gives no plan for an arbitrary GSQL query (no `EXPLAIN` or
  `PROFILE` for interpreted or installed queries). The tab says so
  (`plan.not_available_gsql`) and offers Inspect, which shows the GSQL that ran and its time.
  No change.

## TG-10 Pattern builder and search templates from patterns

- **Where:** `ui/src/features/graphPatterns/pattern.ts` (`dialectOf`), `server/src/routes/datasources/graph.rs`
  (`dialect`).
- **Status:** works on TigerGraph through the GSQL dialect; the GSQL limits (no optional parts,
  fewer operators) are said at the element, by design (board Graph083). No change.

## TG-11 Search templates from a typed query text

- **Where:** `ui/src/features/explore/ExplorePage.tsx` (`templateOf`: only Cypher `$name`s).
- **Problem:** a Cypher text with `$name` parameters can be saved as a search template with
  inputs; an interpreted GSQL query with declared parameters
  (`INTERPRET QUERY (STRING city) ...`) cannot.
- **Proposed fix:** read the declared parameters and their GSQL types from the query header (the
  server's GSQL check already parses them) and offer them as template inputs with fixed types.
  Area `feat/tigergraph-parity-templates`.
- **Status:** not fixed, follow-up PR.

## TG-12 Graph schema tab and schema-aware completion

- **Where:** `graph_schema` in `server/src/datasources/tigergraph.rs`, the Explore tabs
  (`graphTabs` includes GSQL), the GSQL completion (0.8.3).
- **Status:** works. No change.

## TG-13 Explore start guide, help guides, cheat sheets

- **Where:** `ui/src/features/explore/ExploreGuide.tsx`, `ui/src/help/sources/guides.ts`,
  `server/src/datasources/guide_queries.rs`.
- **Status:** works (GSQL guide and checked guide queries). No change.

## TG-14 AI drafting and explaining

- **Where:** `server/src/ai/prompts.rs` (language name and query form per kind).
- **Status:** works ("TigerGraph GSQL", `{"gsql": ...}`). No change.

## TG-15 Shape-generic features

- **Where:** the graph panels, time bar, filters, style rules, export (GraphML, CSV of nodes
  and edges), data links and node actions, dashboard variables from results, alert rules on
  graph results (`ui/src/features/alerting/ruleModel.ts` knows `gsql`), panel snapshots, the
  query cache (`server/src/datasources/cache.rs` includes TigerGraph).
- **Status:** works: these read the `graph` shape, not the source kind; no kind switch found.
  No change.

## TG-16 Docs: explorer described as unavailable for TigerGraph

- **Where:** `docs/guide/panels.md`, `docs/guide/de/panels.md` (explorer paragraph).
- **Fix:** the paragraph says the explorer works with TigerGraph and that "Open as a query in
  Explore" is for Neo4j and Memgraph.
- **Status:** fixed in #519 (`fix/tigergraph-explorer-ui`).
