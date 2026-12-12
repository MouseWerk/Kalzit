# Sharing API

Public links and snapshots of dashboards (docs/PLAN.md, M7 0.7.4; user guide:
[Sharing](../guide/sharing.md)). Sharing inside an organization (granting users and teams access,
copying a dashboard's address with its time range and variables) needs `dashboards:share` and
stays as it is: the person opening it signs in and needs read rights. This page is about people
without an account.

Organization routes are under `/api/orgs/{orgId}/...`, the public routes under `/api/public/...`,
and follow the API conventions (JSON in camelCase, times in Unix milliseconds, lists as
`Page<T>` = `{ items, nextCursor }`, errors as `{ error: { code, message, field?, reason?,
params? } }`).

## Rules of the API

- **Permission `dashboards:public`**: creating public links and public snapshots. Built-in roles
  admin and owner have it; it can be given to custom roles. It is an organization permission, not
  a grant level on a dashboard.
- **Switches**: `sharing.public_enabled` (server, default `false`) and
  `sharing.org_public_enabled` (organization, default `true`, can only turn it off). Both must be on
  for anything public to be created or served. Further server settings:
  `sharing.max_expiry_days` (default `365`), `sharing.snapshot_max_bytes` (default 10 MiB),
  `sharing.snapshots_per_org` (default `500`) and `sharing.snapshot_bytes_per_org` (default
  1 GiB; 1 MiB to 1 TiB). Settings apply at once.
- **Tokens**: 256 random bits in unpadded base64url (43 characters), shown once in the answer that
  creates the link or snapshot, stored only as their SHA-256.
- **Expiry** is required: default 30 days (7 days for an internal snapshot), at most
  `sharing.max_expiry_days` counted from now. It can be changed later with the same bound
  (audited).
- **Revoking is final.** Revoked and expired links and snapshots stay listed with their status
  and are deleted 30 days after they expired or were revoked (an hourly job on the leading
  server). A revoked snapshot's frozen results and its dashboard as shared are deleted at once.
- **Status** (`active`, `suspended` with `suspendedReason`, `expired`, `revoked`) is shown to the
  creator and the organization's admins only. Suspension is not stored: every request checks
  again, so a suspended link works again once the cause is gone, until it expires. Reasons:
  `sharingOff` (a switch is off), `creatorRemoved` (account deleted or disabled, or left the
  organization), `creatorRights` (no longer holds `dashboards:public`, read on the dashboard or
  query rights on one of its sources), `dashboardTrashed`, and for explorations
  `explorationTrashed` (docs/api/explorations.md).
- **Managing**: organization admins (`org:write`) list, change and revoke every link and
  snapshot of the organization; everyone else only their own (`mine`). Someone else's link is
  `404 not_found` for them.
- **Audit**: `public_link.created|expiry_changed|revoked`,
  `snapshot.created|expiry_changed|revoked`, with the dashboard id, never a token.
- **Visitors**: one neutral answer for every token that does not work (unknown, malformed,
  expired, revoked, suspended, a panel that is not there): `404 not_found` with reason
  `sharing.unavailable` and the same message. A revoked, expired or suspended token goes through
  the same checks of its creator as a working one before it is refused, so the time of the answer
  does not tell them apart either. Nothing about visitors is stored but a view count per link and
  snapshot (page loads) and the time of the last one. Page loads are counted in memory and
  written every 10 seconds (and before a list of links or snapshots is answered), so a page load
  writes nothing itself; loads not yet written when a server stops abruptly are lost.
- **Rate limits** (`429 rate_limited` with `sharing.rate_limited`): a client address (IPv6 per
  /64) may send 120 tokens a minute that do not exist; then it is refused for every token until
  the minute is over, so guessing costs only the guesser. The hash of a link or snapshot deleted
  in the last 90 days still counts as known (a tombstone without any other data), so old links
  in browser histories do not use up the budget. Trade-off: many people behind one address (a
  company's NAT) share the budget; only made-up tokens use it up. An existing token (in any
  state) is counted per address and token, 600 requests a minute: one visitor cannot use up a
  link for the others, and a full table of addresses never refuses. Beyond 6000 requests a
  minute to one token from all addresses together, each further request waits half a second
  first; it is never refused for that.
- **Work for visitors**: a panel's answer for a range is reused for 30 seconds (per link, the
  dashboard and panel as stored now with linked content, variables, constants and the link's
  values, rounded range, the creator's rights and the query cache's rights generations of its
  sources), so visitors cannot make the server run the panel's steps over and over. The kept
  answers take at most an eighth of `datasources.cache_max_bytes` together, as the JSON text
  sent plus 512 bytes each, and at most 4096 of them; one larger than a sixteenth of that is
  sent, not kept. Only an answer every query of gave a result is kept: an error (a busy server, a
  failed step, a failed source) goes to that visitor alone. Steps for visitors run in a few
  slots shared by the whole server (panels without steps need none); a run that waits more than
  10 seconds for a slot answers the neutral error, and a run stops when the visitor goes away.
- **Query slots for visitors**: an answer that is not reused runs in slots of its own, 4 per
  organization at once on each server, never in the query slots its link's creator works with
  (8 per person). A page asks for all its panels at once, so a request waits up to 10 seconds
  for one of those slots, behind at most 16 others of the organization; then, or at once when 16
  already wait, it is refused with `429 rate_limited`, reason `sharing.busy` and `Retry-After`.
  A range over the link's range limit (below) is refused before it waits. The public page asks again after that wait, a few times, and then says the
  server is busy. The visitors of one link may run at most 30 distinct ranges a minute on each
  server (a range already run in that minute runs again freely); a further one is
  `429 sharing.rate_limited` until the minute is over. These limits are kept in each server's
  memory, not shared across a cluster: behind a load balancer with several servers they apply
  per server.
- **Headers**: every public answer, refusals included, carries `Cache-Control: no-store`,
  `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`; the pages under `/public/` carry
  `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer` too. Request logs, timeouts included,
  show public paths with `[token]` in place of the token.
- **Signed-in people only publish**: creating a public link or a public snapshot, or changing
  the expiry of a link or snapshot, with an API token is `403 token.not_for_this_route`; internal
  snapshots may be made with one. The `sharing.*` settings of an organization are not changed
  with a token either.
- **Saving what a live link shows** (owner decision D1): saving a dashboard (or restoring one of
  its versions) that has active public links, or saving or restoring a version of a library
  panel or saved analysis such a dashboard shows, needs `dashboards:public`:
  `403 sharing.public_links_active` with `links` (the number of links) on the field `model`
  (`version` for a restore). A provisioning plan or apply that changes such a dashboard is
  refused the same way (field `files`). Live links stay live.

## Switches and limits

`GET /orgs/{orgId}/sharing` (member): `{ serverPublic, orgPublic, maxExpiryDays,
snapshotMaxBytes }`, the two switches and the two limits as they are in effect now. The settings
themselves need `settings:read`; this answer lets the Share dialog of every member say what is
possible before a request is refused.

## Public links

### Create

`POST /orgs/{orgId}/dashboards/{dashboardId}/public-links` (`dashboards:public`, read on the
dashboard, `datasources:query` on every source its panels use; `409 sharing.public_off` when a
switch is off, `403 sharing.sources_forbidden` without the query rights)

```json
{
  "expiresAt": 1801234567000,
  "maxWindowMs": 604800000,
  "timeRange": { "from": "now-24h", "to": "now" },
  "variables": { "region": "Nord" }
}
```

Every field may be left out: 30 days, 7 days, the dashboard's range and its current variable
values. `maxWindowMs` is how far back visitors may look: any range from `now - maxWindowMs` to now
(1 minute up to `sharing.max_expiry_days`). Variables are checked like a panel query's
(`variables.*` reasons); constants are the dashboard's own and cannot be sent.

`201 { link: PublicLink, token }`. The page for visitors is `/public/dashboards/{token}`.

### List, change, revoke

- `GET /orgs/{orgId}/public-links?mine=&dashboardId=&limit=&cursor=` (member): `Page<PublicLink>`,
  newest first. Without `org:write` only the caller's own.
- `PATCH /orgs/{orgId}/public-links/{linkId}` (creator or admin): `{ expiresAt }`, answers the
  `PublicLink`; `409 sharing.revoked` or `sharing.expired` for one that ended.
- `POST /orgs/{orgId}/public-links/{linkId}/revoke` (creator or admin): `204`; again
  `409 sharing.revoked`.

`PublicLink`: `id`, `dashboardId`, `dashboardTitle` (absent when the caller may not read the
dashboard), `createdBy`, `createdByName`, `createdAt`, `expiresAt`, `maxWindowMs`, `timeRange`,
`variables`, `views`, `lastViewedAt`, `revokedAt`, `status`, `suspendedReason`.

### For visitors

Every request checks: the token, revocation, expiry, both switches, the creator's membership
and account, `dashboards:public`, read on the dashboard (not in the trash) and query rights on
every source of its panels, all as they are now.

- `GET /public/dashboards/{token}`: `{ dashboard: PublicDashboard, timeRange, maxWindowMs,
  expiresAt, now }`; counts a view. `now` is the server's clock, which the window is counted
  from: a page works its ranges out from it, not from the browser's clock.
- `POST /public/dashboards/{token}/panels/{panelId}/query` with `{ timeRange: { from, to } }`
  (absolute milliseconds): runs the panel's stored queries as its creator, with the link's
  variable values, and answers `QueryResponse`. The range must lie within the last `maxWindowMs`
  (with a minute of slack at both ends, for the time a request takes and a browser clock that is
  slightly off): `422 sharing.window_exceeded` otherwise.
  Any other field (variables, limits, cursors, refresh) is `422 request.body_invalid`; no free
  query can be sent. The range is rounded up to whole minutes before it runs, so visitors of the
  same link share the creator's cached answers.
- `POST /public/dashboards/{token}/panels/{panelId}/query/stream` with the same body: the panel's
  graph queries as a stream (docs/api/datasources.md, "Streamed graph queries"), as network and
  hierarchy panels read them. A graph result too large to go to the browser whole is held on the
  server once per link and panel for all its visitors (board Graph087, D18), within the
  organization's hold limits and a quarter of `graph.hold_max_server_bytes` for all public links
  together (`graph.hold_busy` otherwise); the next visitor with the same stored content, values
  and range is served from it without a read. A changed dashboard, panel or value releases it.
- `GET /public/dashboards/{token}/graph/results/{resultId}` and `POST .../summary`, `.../open`,
  `.../search`: the held result of one of the link's panels, as the organization's routes of
  docs/api/datasources.md answer them, with the link checked as above on every request. Visitors
  see the groups as the panel shows them: levels other than by label are `403`. A result the link
  does not hold (another link's included) answers `404 graph.result_gone`; a link that stopped
  working answers `sharing.unavailable` like every other public route. This work runs in the
  organization's query slots for visitors (`429 sharing.busy` as below) and in turns of its own,
  apart from the members' work on held results (the stream's overview of a held result too); a
  request that waits 10 seconds for such a turn is refused the same way. A slot and a turn stay
  taken until the work ends, also when the visitor goes away before it.

`PublicDashboard` holds what draws the dashboard: title, time zone and week settings, rows, and
per panel its id, type, title, description, grid, row, own range or shift, its shown queries as
`targets` (`{ refId, hide: false }`), options and field settings without links (`dataLinks`,
cell `link`), and its `interplay` (keys and switches; the visitor's browser runs it). A graph
panel's `actions` keep only those marked `public` that open an address outside Kalzit; actions
into Kalzit (dashboards, pages) never reach a public page. It never holds query text, data source ids or names, annotations, dashboard links,
panel links, library panel or saved analysis ids, constants, tags, hidden queries or steps.
Variables come with their fixed value.

Answers hold only what the panel shows (owner decision D2), worked out on the server for links
and snapshots alike: the panel's enabled steps run there (the page draws the answers without
steps), answers of hidden queries are left out, and a network or hierarchy panel whose
property details are off (`clickDetails: false`) keeps only the node and edge properties its
options name (colour, size, edge width, time, variable, the properties of its interplay keys,
those its public actions read, what its saved filters read and what its time bar reads,
`options.filters` and `options.timeBar` with the end of a lifetime, each only on the nodes of the
filter's or source's label or the edges of its type) and the one each node is shown with:
the panel's `caption` property when it has text, else the first of `name`, `title`, `label`,
`displayName`, `caption`, `id` and `key` with text, as the panel picks it. Those properties
keep only texts, numbers and yes/no, and the typed values the panel reads (`int64`, `decimal`,
`date`, `dateTime`, `localDateTime`) as `{$type, value}`; an object or a list, another typed
value, or a typed value holding an object or list, is left out. On the network panel's layouts
`coordinates` and `map` a node also keeps the coordinates of its place and nothing around them:
the properties the layout reads, picked as the panel picks them over the nodes it draws (the
results in the order of the queries, a repeated node taking the later values, cut to
`nodeLimit`; the named `layoutPoint`, `layoutX` and `layoutY`, else, as on the map when the
named pair is off the earth, the panel's own choice), as bare numbers or a point
`{$type, srid?, x, y}`, each value only in the last result that carries it and only when the
node has its whole place (on the map only on the earth). The answer names the pick in
`panelOptions` (`layoutPoint`, `layoutX`, `layoutY`) when a node has a place, which the page
lays over the panel's options, so it does not pick again among what is left. Hierarchy and path
panels and other layouts keep no place.

Every graph panel's answers hold only what the panel shows, put together over its queries as
the page does. Network and hierarchy panels: the nodes they draw (cut to `nodeLimit`), each
edge once when both ends of its last copy are drawn, no paths. A network or hierarchy panel read
as a stream or frozen in a snapshot whose graph is larger than the server sends whole (5,000
nodes or 20,000 edges once trimmed, as the stream decides) draws that graph as groups of all its
nodes (board Graph087, D18): no node of it is cut for `nodeLimit`, while hidden queries, steps
and properties are trimmed as described here. The panel's other graphs are cut as the canvas
cuts them, to `nodeLimit` less the places the held graph's overview takes (one per label group;
none of their nodes when the overview takes every place).
Visitors work in such a graph with the panel's stored filters (`options.filters`), applied on the
server within the limits they were saved under: filters a visitor sends are ignored, so a filter
that hides nodes leaves them out of every group, opening and search. A held result does not take
lifetimes or values read as times: dimming ones are left aside, as the canvas does, and a hiding
set with one answers `422 graph.filter_unsupported` for that panel. The stream's overview, counts
and schema and the result's status keep to those filters too; when the work on a hiding set fails,
the stream sends an error line and nothing of the result.
A graph the server sends whole (at or below those sizes, on a link's stream and answer and in
internal and public snapshots) keeps to the panel's stored hiding filters too, worked out on the
server as the canvas works them out on the nodes it draws: the nodes they hide, the edges they
hide and the edges with a hidden end do not go out, and a label or edge type left without nodes
or edges is not named in the schema; of the notices only that the read ended early stays.
Dimming filters hide nothing and leave the graph as it is. A hiding set with a lifetime or a
value read as a time answers `422 graph.filter_unsupported` with the filter's place (`filter`)
in place of that graph, also in a snapshot; when the work on a hiding set fails, or a stored set
does not read, the neutral error goes out in its place. Members get the graph whole, as before.
A graph that is large only by edges whose ends the panel does not draw is not held and is cut
like the others. A path panel (no `nodeLimit`; it
draws up to 20,000 nodes) shows its first 50 paths: the nodes and edges on them and both ends of
those edges; the paths after the 50th stay as empty paths, so the page can say how many there
are; a step of a shown path no result holds stays, and the page shows its bare id. A path panel
has no `clickDetails`: its nodes and edges keep their properties, and values a step computed
along a path are left out, as the page lists none. An edge
repeated by id goes out once, in the place of its first copy with the content of its last, as
the page orders it. No panel draws suggested edges, so none go out. As the cut nodes are not
sent, a public network or hierarchy panel does not say that its node limit cut the result: by
design, no counts of what was left out are sent. The graph's schema names only the labels of
the nodes and the types of the edges that go out, and lists, per label and edge type, only the
properties left on that label's nodes or that type's edges; a name that is both a label and an
edge type lists the label's. As labels the panel hides are not named, a public page can give
labels other colours and shapes than the signed-in view, which orders them by all labels of the
result.

A step that fails, or does not even parse, answers the neutral error instead of being skipped.
Answers keep their shape (`frame`, `documents`, `graph`, `trace`) but lose the executed
statement, paging cursors, notices and step reports; a failed query answers only its code
(`datasource_error`, also for a failed step, or `query_timeout`) with the message "the query
failed". Panels repeated per variable value are shown once, with the stored value.

Known limitation: documents and trace answers are not trimmed to the fields their panel
displays yet, and frames keep every field after the steps, since no panel setting hides one
today. The panel work in 0.7.4 and 0.7.5 defines which fields the documents, document card and
trace panels display; the public trimming follows it then.

## Snapshots

A snapshot freezes the results of every panel at the moment it is made, in their native shape,
in Kalzit's database. Viewing one never runs a query.

### Create

`POST /orgs/{orgId}/dashboards/{dashboardId}/snapshots` (member; read on the dashboard, and
`dashboards:share` on it for an internal snapshot or `dashboards:public` plus the switches and
query rights for a public one)

```json
{
  "title": "Umsatz Oktober",
  "timeRange": { "from": 1801000000000, "to": 1801086400000 },
  "variables": { "region": "Nord" },
  "expiresAt": 1803000000000,
  "public": false
}
```

Only `timeRange` (absolute) is required. Panels run one after another as the caller; the
dashboard as shared and the answers together may be at most `sharing.snapshot_max_bytes`
(`422 sharing.snapshot_too_large` with `max` and `size`).

Network and hierarchy panels read as a stream does, within the organization's hold limits
(`503 graph.hold_busy` when the server's memory for large graph results is full). A graph result
larger than the server sends whole is not stored whole (board Graph087, D19): the snapshot keeps
what the panel's canvas draws, given per panel id in `graphViews`:

```json
{
  "graphViews": {
    "g1": {
      "levels": [{ "by": "label" }],
      "expand": [],
      "open": [{ "group": "g:Produkt", "max": 19200, "edges": 100000, "partial": false }],
      "pulled": [{ "id": "c7", "path": ["g:Kunde"] }],
      "result": "r_3f9c"
    }
  }
}
```

`levels`, `expand`, `open` and `pulled` are the canvas's (docs/api/datasources.md, "Held graph
results"; at most 3 levels, 500 divided or open groups and 1,000 pulled-out nodes, `422`
otherwise). Its open groups' `max` and its pulled-out nodes together draw at most the panel's
`nodeLimit` (`422 graph.draw_budget` with `nodes` and `max`). A public snapshot groups by label
alone, as visitors do: other levels would show the values of a property the panel may not show
(`422 graph.level_invalid`, field `graphViews`). The `path` of a pulled-out node is not kept as
sent: the server works it out from the result and leaves out a node the result does not hold.
The panel's stored filters (`options.filters`) apply to the frozen view as on the canvas: a filter
that hides nodes leaves them out of the snapshot, internal or public, and a dimming one marks
them in the answers. Dimming filters on a lifetime or a value read as a time are left aside; with
a hiding one the snapshot keeps nothing of that graph (no nodes, groups or counts) and says why
(`graph.snapshot_filters_unsupported`), and the rest of the snapshot is made. `result` names the creator's held result the canvas draws: community and
component levels keep the groups worked out on it (by node id, for the result read again for the
snapshot), when the creator may have them worked out (`datasources:query` on its source). Nothing
is worked out for the snapshot: when such a level's groups are not at hand (no or another
`result`, released, never worked out, or no query rights), the view is frozen by label with its
label groups open and its pulled-out nodes, and says why (`graph.snapshot_levels_gone`,
`graph.snapshot_levels_forbidden`; `graph.snapshot_levels_unsuitable` for levels the result does
not divide by). A result read for another range or other variable values than the snapshot's
counts as not at hand.
An open group's `edges` is the edge budget it was opened with; the pulled-out nodes are frozen
with the open groups' nodes beside them, as the canvas asks for them. The edges between two open
groups a bundle joins (the bundled arcs) are frozen as the canvas asks for them too: per pair, the
later group's edge budget less its own inner edges, shared evenly among the earlier groups it is
joined to; of those, only edges whose two ends the snapshot draws (an open group's node or a pulled-out one)
are kept, so a group opened in part brings no edge to a node it did not draw.
Freezing runs off the request threads within `datasources.query_timeout_secs` (`504
query_timeout`) and stops when the request goes away. The view applies to the first such graph of the panel; a panel without one, and any
further large graph, keeps its overview by label with nothing open. Open groups the overview does
not draw are left out; a
group that grew since the canvas drew it keeps its best connected nodes within its places.

Such a graph is stored in the `graph` shape with what is drawn in `nodes` and `edges` (trimmed as
for visitors) and a `frozen` entry: `levels`, `expand`, `open`, `pulled`, the `summary` of the
groups and bundles, `answers` (one per open group, one per pair of open groups with the edges
between them, and one for the pulled-out nodes, each
`{ group?, between?, nodes, edges, nodesOf, edgesOf, missing, fadedNodes?, fadedEdges? }` with
positions into `nodes` and `edges`; `between` names the pair) and `complete`. A view frozen by
label carries its reason as a notice of the graph. Groups that were closed stay closed: their
nodes are not in the snapshot. When the snapshot would be too large and closing one open group
of a graph makes it fit, the refusal names the smallest such group: `size`, `panelId`, `group`,
`groupCaption` and `groupBytes` (what closing the group saves: the view is frozen again without it,
for at most the three smallest groups that seem to make it fit, while a quarter of the query time
is left; when none does or the time runs out, the refusal names no group). `201 { snapshot: SnapshotSummary, token?, notices? }`,
where `notices` lists `{ panelId, notice }` for each view frozen by label; a
public snapshot's page is `/public/snapshots/{token}`. Without `expiresAt` an internal snapshot
stays 7 days, a public one 30.

Every snapshot runs all panel queries and keeps its results, so creating them is bounded:

- one person may make 10 snapshots a minute on each server (`429 rate_limited`,
  `sharing.snapshot_rate_limited` with `max`; counted in the server's memory, so per server
  in a cluster); a request refused for another reason before the panels run does not count;
- an organization keeps at most `sharing.snapshots_per_org` snapshots (`409
  sharing.too_many_snapshots` with `max`), and at most `sharing.snapshot_bytes_per_org` bytes in
  them together (`409 sharing.snapshot_storage_full` with `max`). Every snapshot that is not
  revoked counts, expired ones too until they are deleted 30 days later; revoking one frees its
  place and its bytes at once (its frozen results and the dashboard as shared are deleted then). Both caps are checked before the panels run and again when the
  snapshot is stored.

### Read and manage

- `GET /orgs/{orgId}/snapshots/{snapshotId}` (read on the dashboard): `{ snapshot, dashboard:
  PublicDashboard, results: { [panelId]: QueryResponse } }`; counts a view. Revoked and expired
  ones are `404`.
- `GET /orgs/{orgId}/dashboards/{dashboardId}/snapshots` (read on the dashboard): the open
  snapshots of the dashboard.
- `GET /orgs/{orgId}/snapshots?mine=&dashboardId=` (member): as for links.
- `PATCH /orgs/{orgId}/snapshots/{snapshotId}` and `POST .../{snapshotId}/revoke`: as for links;
  someone who may read the dashboard but did not make the snapshot gets `403`.

`SnapshotSummary`: `id`, `dashboardId`, `dashboardTitle` and `title` (both absent when the caller
may not read the dashboard: a snapshot's title is the dashboard's by default), `public`, `createdBy`,
`createdByName`, `createdAt`, `expiresAt`, `timeRange`, `sizeBytes`, `views`, `lastViewedAt`,
`revokedAt`, and `status`/`suspendedReason` for the creator and admins. Only public snapshots can
be suspended; internal ones are seen with the viewer's own read right.

`GET /public/snapshots/{token}`: `{ title, timeRange, createdAt, expiresAt, dashboard, results }`
after the same checks as a public link (query rights on the sources the results came from).

## Reasons

As in docs/api/datasources.md, "Reasons": `reason` and `params` next to `code`, translated by the
UI, with `message` as the English fallback.

| Reason | Params | When |
|---|---|---|
| `sharing.unavailable` | | `404 not_found`: a public token that does not work, for whatever reason |
| `sharing.rate_limited` | | `429 rate_limited`: too many public requests from the address or for the token, or too many distinct ranges for one link |
| `sharing.busy` | | `429 rate_limited`: every query slot for visitors of the organization's public links stayed busy for 10 seconds |
| `sharing.snapshot_rate_limited` | `max` | `429 rate_limited`: the caller made `max` snapshots within the last minute |
| `sharing.too_many_snapshots` | `max` | `409 conflict`: the organization keeps `sharing.snapshots_per_org` snapshots |
| `sharing.snapshot_storage_full` | `max` | `409 conflict`: the organization's snapshots would take more than `sharing.snapshot_bytes_per_org` bytes |
| `sharing.public_off` | | `409 conflict`: public sharing is off for the server or the organization |
| `sharing.sources_forbidden` | | `403 forbidden`: the caller may not query every source of the dashboard's panels |
| `sharing.expiry_invalid` | `maxDays` | `expiresAt` not in the future or beyond the longest expiry |
| `sharing.window_invalid` | `min`, `max` | `maxWindowMs` outside 1 minute to the longest expiry |
| `sharing.range_invalid` | | the link's `timeRange` is not `now`, relative or ISO |
| `sharing.window_exceeded` | `maxWindowMs` | a visitor's range does not lie within the last `maxWindowMs` |
| `sharing.snapshot_too_large` | `max`, `size`; with `panelId`, `group`, `groupCaption`, `groupBytes` when closing a group makes it fit | the snapshot would be larger than `sharing.snapshot_max_bytes` |
| `sharing.public_links_active` | `links` | `403 forbidden`: the save reaches active public links and the caller lacks `dashboards:public` |
| `sharing.revoked` | | `409 conflict`: the link or snapshot was revoked; revoking is final |
| `sharing.expired` | | `409 conflict`: the link or snapshot has expired |
