# API: dashboard model version 2, annotations, playlists, panel view state and library panels

The routes and model parts that make dashboards more than a grid of panels, exactly as the server
implements them. General rules (docs/ARCHITECTURE.md, "API conventions", and
docs/api/settings-dashboards.md) apply: JSON in `camelCase`, ids are UUIDv7 strings, times are
Unix milliseconds, errors are `{"error": {"code", "message", "field"?}}`, unknown body fields and
query parameters are `422 validation`, lists are `Page<T>` (`limit` 1 to 200, default 50).

## Dashboard model, schemaVersion 2

Version 2 adds the parts below. Each is optional with an empty default; a version 1 model is
migrated by setting `schemaVersion` to 2 and nothing else (`dashboards/model.rs`, `v1_to_v2`).
Clients may keep sending version 1; the server stores and answers the current version.

```ts
interface DashboardModel {                       // in addition to version 1
  tags?: string[];                               // up to 20, 1 to 50 characters, no surrounding spaces,
                                                 // each once regardless of case
  rows?: Row[];                                  // up to 100, display order
  annotations?: AnnotationQuery[];               // up to 20
  links?: DashboardLink[];                       // up to 50
}
interface Row {
  id: string;                                    // 1 to 64 characters, unique among rows
  title?: string;                                // up to 200 characters
  collapsed?: boolean;                           // as the editor saved it; viewers toggle without saving
  repeat?: { variable: string };                 // a variable with multi: true
}
interface Panel {                                // in addition to version 1
  rowId?: string;                                // a row of this dashboard; grid.y then counts from the row's top
  repeat?: { variable: string; direction: "horizontal" | "vertical"; maxPerRow?: number };  // 1 to 24
  timeFrom?: string;                             // relative range of its own: "now-24h", "now-7d/d"
  timeShift?: string;                            // 1 to 5 digits and a unit (s m h d w M y): "1d"
  maxDataPoints?: number;                        // query options: 1 to 10000 points per series
  minInterval?: string;                          // 1 to 5 digits and s, m, h or d, at most a day: "30s"
  cacheTimeout?: string;                         // as minInterval, at most a day: "5m"
  hideTimeNote?: boolean;                        // the header leaves out the own range and shift; true or absent
  links?: { title: string; url: string; newTab?: boolean }[];  // up to 20; data links
  libraryPanelId?: string;                       // shows that library panel; targets must be empty
  analysisId?: string;                           // shows that saved analysis (docs/api/analyses.md, "Linked panels"); targets must be empty
  templateInputs?: Record<string, { variable: string } | { value: unknown }>;  // with analysisId: a search template's inputs (docs/api/analyses.md, "Linked panels")
  description?: string;                          // 1 to 1000 characters, line breaks allowed, not only white space
  transparent?: boolean;                         // drawn without the card's surface and border; true or absent
  interplay?: {                                  // linked panels (0.8.4): runs in the browser, never stored per viewer
    give: boolean;                               // passes its selection on
    take: boolean;                               // follows the others' selection (filters rows, marks nodes)
    keys?: { label: string; property: string; key: string }[];  // graph panels; up to 20, each name 1 to 100 characters
    fields?: { field: string; key: string }[];   // other panels: a field carrying a key; up to 20
  };
}
interface Target {                               // in addition to version 1
  hide?: boolean;                                // kept with the panel but not run, unless an enabled step reads it; true or absent
}
interface Variable {                             // in addition to version 1
  multi?: boolean;                               // custom and query variables only
  includeAll?: boolean;                          // custom and query: "All" is offered first; true or absent
  allValue?: string;                             // needs includeAll; 1 to 1000 characters: what "All" sends instead of the list
  allowCustom?: boolean;                         // custom and query: values outside the list may be typed in
  regex?: string;                                // query only; 1 to 1000 characters, "/pattern/flags" or the bare pattern
  sort?: "alphabetical" | "alphabeticalDesc" | "numerical" | "numericalDesc"
       | "caseInsensitive" | "caseInsensitiveDesc";   // query only; absent keeps the query's order
  refresh?: "load" | "timeRange";                // query only; absent reads the options on every new range
  staticOptions?: { value: string; label?: string }[];  // query only; up to 100, distinct values, listed after the query's
  datasourceKind?: string;                       // datasource only, required: the kind offered ("postgres")
  onValue?: string;                              // switch only, required: sent when on (up to 1000 characters)
  offValue?: string;                             // switch only, required: sent when off; differs from onValue
  hide?: "label" | "variable";                   // what the variable bar leaves out; the value still applies
}
// Variable types after version 0.7.5 (schemaVersion 2):
//   "datasource": current is the default source's id (required); regex filters source names.
//   "adhoc": datasourceId names the source (no "$name"); current is a list of
//            { key, operator: "=" | "!=" | "=~" | "!~" | "<" | ">", value }, at most 20 per dashboard.
//   "switch": current is onValue or offValue.
// A panel target's datasourceId may be "$name" of a "datasource" variable.
interface AnnotationQuery {
  id: string;                                    // unique among annotation queries
  name: string;                                  // 1 to 200 characters
  datasourceId: string;
  query: unknown;
  enabled?: boolean;                             // default true
  color?: number;                                // 1 to 8, an entry of the chart palette
}
type DashboardLink =
  | { type: "dashboards"; tag: string; title?: string; newTab?: boolean }   // dashboards with that tag
  | { type: "url"; title: string; url: string; newTab?: boolean };
```

Panel titles and descriptions refuse invisible direction and format characters (bidi
embeddings, overrides and isolates, direction marks, the zero-width space, word joiners, the byte
order mark) and the line and paragraph separators U+2028 and U+2029, as appearance texts do.

`description` and `transparent` came with version 0.1.0's edit mode. Models are read with unknown
fields refused, so a server from before them refuses a dashboard that uses them: returning to such
a version needs the database backup taken with the update, or those panels saved without them
first.

**"All".** A variable with `includeAll` offers "All" first and, without another stored value,
opens with it; a selection of "All" is stored as `current: "$__all"` (or `["$__all"]` for several
values). The marker never reaches a query: the browser sends the list of every value the variable
offers (a custom variable's own options, a query variable's options as last loaded), or exactly
`allValue` when it is set, as one value. Values go to the database as parameters, never as text in
the query: SQL binds one parameter per value (`region IN ($region)` becomes `region IN ($1, $2)`),
PromQL matches a pattern of escaped values (`a\.b|c`). The server accepts `allValue` sent alone
as the dashboard's own value: it counts as checked like a custom variable's option, so a pattern
such as `.*` stays a pattern in PromQL. A list has at most 1,000 values (`variables.list_too_long`);
longer ones need `allValue`. The browser holds the panels, annotations and links that use a query
variable at "All" until its options have loaded, and shows the options query's error on them when
it fails, instead of running them with an empty list.

Where the server runs stored queries with an "All" it did not get as a list, it fills the marker
in itself (`routes::query::expand_all`): share links (public links and snapshots, saved without
values or with "All" from the share dialog), reports (the dashboard's saved values or "All" taken
from the dashboard), AI tools (`run_panel` with the saved values), the options route (another
variable a query variable uses) and the panel route. It uses `allValue`, else a custom variable's
options, else it runs the query variable's options query with the rights of whoever the run
belongs to: the public link's or report's creator (checked again on every run), the signed-in
person for AI tools (the variable's source must then be open to AI too) and for the dashboard's
own routes. That person must be able to read the dashboard; the regex, order, fixed options and
the list cap apply as in the options route. Only the variables the queries about to run use are
read this way (and those their own queries use). An options query that fails is the panel's error
(`variables.all_options_failed`, with the variable's name and the database's message), never an
empty list; public visitors get only the neutral unavailable answer, never the variable or the
source's error. For public links and snapshots the options queries' sources count among the
link's sources: the creator needs `datasources:query` on them to share, and losing it suspends
the link like losing it on a panel's source. Public links, snapshots and reports also check that
right when the options query runs; AI tools check the options query like the panel's own (open to
AI, chosen, no excluded field named). The share dialog, copied links (`var-name=$__all`) and "Bericht anlegen" carry "All"
as the marker, so the values are read when the link or report runs, not frozen when it was made.

**Typed values.** `allowCustom` lets the bar take a value outside the list. A custom variable's
typed value is then a free value: bound as a parameter, never an identifier and never a pattern
in PromQL; values from its options stay checked.

**Data source variables, ad hoc filters and switches.** A `datasource` variable lets the bar
switch the source of every panel target written as `$name`; its saved default is what saving
checks and what reading the dashboard authorizes, another pick needs the viewer's own
`datasources:query` (docs/api/datasources.md, "Variables"). An `adhoc` variable holds filters
the server builds into every target of its source (docs/api/datasources.md, "Ad hoc filters").
A `switch` sends one of its two values, both checked like a custom variable's options.

**Hidden variables.** `hide: "label"` shows the control without its name (the name stays for
screen readers), `hide: "variable"` leaves the variable out of the bar; its value still applies,
and public links and snapshots leave it out of their list of variables.

`includeAll`, `allValue`, `allowCustom`, `regex`, `sort`, `refresh`, `staticOptions`, the types
`datasource`, `adhoc` and `switch`, `datasourceKind`, `onValue`, `offValue` and `hide` came after
version 0.7.5 under `schemaVersion` 2 (optional, left out while unset); a server from before them
refuses a model that sets one.

**Query options** (`maxDataPoints`, `minInterval`, `cacheTimeout`, `hideTimeNote`) came after
version 0.7.5; a server from before them refuses a dashboard that uses them, as above. The server
applies the first three to the panel's stored queries wherever they run (the panel query route,
live updates, exports, field distributions, reports, public links and snapshots), whatever the
request asks:

- `maxDataPoints` is the most points per series: a request asking for more gets this many, and
  `$__interval` is never finer than the range spread over them. A request may ask for fewer
  points or a coarser interval.
- `minInterval` raises a finer `$__interval` to it.
- `cacheTimeout` shortens the query cache's time for the panel's answers to it; it never
  lengthens what the data source sets, and sources without the cache ignore it. An answer kept
  longer (by another panel with the same query) is not served to this panel past its time.
- `hideTimeNote` only hides the note on an own range or shift in the panel's header.

`timeFrom` and `timeShift` are resolved where "now" is known: the browser sends the panel's
range with each request (`panelRange`), reports work it out on the server.

Rules:

- A repeat must name a variable with `multi: true`. With "All" picked, it repeats per value "All"
  stands for. A panel inside a repeated row cannot repeat
  on its own.
- **Link addresses** (`links[].url` of the dashboard and of panels) must start with `http://`,
  `https://`, `mailto:` or `/` (a path on this server, not `//host`), written out: no spaces
  before it, no variable in the scheme. `javascript:`, `data:`, `vbscript:` and every other
  scheme are refused. Variables (`${name}`) may appear after the scheme; the browser fills them in
  and checks the result again before it shows the link.
- Annotation queries are stored queries: saving checks `datasources:query` on the data source of
  every new or changed one, as for panel targets.
- A new `libraryPanelId` (one the stored version did not have) must name a library panel of the
  organization that the caller may read; otherwise `422 validation` on `model` ("library panel
  ... does not exist"); one in a trashed folder counts as missing. Keeping an existing reference
  needs no access to it. A save that adds references takes the organization's lock first and
  checks them again inside its transaction, as a library panel's delete takes the same lock
  before it counts the uses, so a reference never outlives the panel it names.
- A panel with `libraryPanelId` is a slot: it holds the place (`id`, `grid`, `rowId`, `repeat`)
  and, for readability, `type` and `title`; `targets`, `transformations` and `links` must be
  empty (`422 validation` on `model`), since the library panel holds them.

`Dashboard` answers carry the library panels the model references:

```ts
interface Dashboard {                            // in addition to settings-dashboards.md
  libraryPanels: Record<string, { id: string; name: string; version: number; model: LibraryPanelModel }>;
  analyses: Record<string, { id: string; title: string; version: number; model: AnalysisModel }>;  // linked saved analyses
}
interface DashboardSummary {                     // in addition
  tags: string[];
}
```

Reading the dashboard shows these library panels and runs their queries, whatever folder they
live in, as it runs the dashboard's own stored queries: whoever placed the panel there had read
access and shared it with the dashboard's readers. A library panel deleted since (only possible by
purging its folder) is missing from the map; the panel route then answers `404 not_found`.

`GET /orgs/{orgId}/dashboards?tag=` lists dashboards with that tag (any case).

### `POST /orgs/{orgId}/dashboards/validate`

Any member. Body `{"model": unknown}`. Checks the model as a save would (migrations, rules, size)
and answers `{"model": DashboardModel}` as it would be stored; `422 validation` field `model`
otherwise. Data sources and library panels are checked on save, where the caller's rights count.

## Annotations

```ts
interface Annotation {
  id: string;
  dashboardId: string;
  panelId: string | null;          // null: shown on every time panel of the dashboard
  time: number;
  timeEnd: number | null;          // set for a span
  text: string;                    // 1 to 2000 characters, line breaks allowed
  tags: string[];                  // as dashboard tags
  version: number;
  createdBy: string | null;
  createdAt: number;
  updatedBy: string | null;
  updatedAt: number;
}
```

Reading needs `dashboards:read` on the dashboard. Writing needs read access and either the
org-wide `annotations:write` or `dashboards:write` on the dashboard (a grant counts). A dashboard
the caller cannot see is `404 not_found` on every route; a trashed one is readable, and writes
answer `409 conflict`. Events are recorded on the dashboard (`resource_type` `dashboard`,
actions `annotation.created`, `annotation.updated`, `annotation.deleted`, summary
`{"annotationId"}`), so the audit view hides them with a restricted dashboard. Purging the
dashboard deletes its annotations.

### `GET /orgs/{orgId}/dashboards/{dashboardId}/annotations?from=&to=`

`from` and `to` are required (a valid range, else `422 validation`). `Page<Annotation>` of the
annotations overlapping the range, oldest first (`time`, then `id`).

### `POST /orgs/{orgId}/dashboards/{dashboardId}/annotations`

Body `{"time", "timeEnd"?, "text", "tags"?, "panelId"?}`. Answers `201` with the `Annotation`.
`422 validation` with field `time`, `timeEnd` (before `time`), `text`, `tags` or `panelId` (not a
panel of the dashboard's current version). Create, change and delete take the organization's
lock and check inside their transaction that the dashboard still exists outside the trash.

### `PATCH /orgs/{orgId}/dashboards/{dashboardId}/annotations/{annotationId}`

Body `{"version", "time"?, "timeEnd"?, "text"?, "tags"?}`; `"timeEnd": null` makes it a point in
time. `409 version_conflict` with `current: Annotation`.

### `DELETE /orgs/{orgId}/dashboards/{dashboardId}/annotations/{annotationId}`

`204`; deleted for good.

### `POST /orgs/{orgId}/dashboards/{dashboardId}/annotation-queries/{queryId}/query`

Runs one stored annotation query, with the access and variable rules of the panel route
(docs/api/datasources.md). Body `{"timeRange", "variables"?}`; answers `QueryResponse` with the
outcome under the query's `id`. An unknown query id is `404 not_found`. The UI reads a frame's
first time field as the time, a field named `timeEnd` as the end, `text` (else the first text
field) as the text and `tags` as tags; nothing is converted on the server.

## Playlists

```ts
type PlaylistItem = { type: "dashboard"; dashboardId: string } | { type: "tag"; tag: string };
interface Playlist {
  id: string;
  name: string;                    // 1 to 100 characters
  intervalSeconds: number;         // 10 to 86400
  items: PlaylistItem[];           // up to 100
  version: number;
  createdAt: number;
  updatedBy: string | null;
  updatedAt: number;
}
```

Reading and playing need org-wide `dashboards:read`, changing needs `dashboards:write`. A
playlist never names a dashboard to someone who may not read it: entries for such dashboards are
left out of every answer, and kept at their positions when the caller saves. Entries naming a
purged dashboard are dropped on the next save. The limit of 100 counts the kept entries too.
Naming a dashboard the caller cannot read is `422 validation` field `items`. Audited as
`playlist.created`, `playlist.updated`, `playlist.deleted`.

| Route | |
|---|---|
| `GET /orgs/{orgId}/playlists` | `Page<Playlist>` by name |
| `POST /orgs/{orgId}/playlists` | `{"name", "intervalSeconds", "items"?}`, `201` |
| `GET /orgs/{orgId}/playlists/{playlistId}` | the `Playlist` |
| `PUT /orgs/{orgId}/playlists/{playlistId}` | `{"version", "name", "intervalSeconds", "items"}`; `409 version_conflict` |
| `DELETE /orgs/{orgId}/playlists/{playlistId}` | `204` |
| `GET /orgs/{orgId}/playlists/{playlistId}/play` | `{"intervalSeconds", "items": [{"id", "title"}]}`: the dashboards to show in order, tags expanded by title, each once, trashed and unreadable ones left out |

## Panel view state

What a viewer keeps of their own exploration of a dashboard panel (a graph panel's pins and
selection, where they dragged nodes to, what they hid, and the filters of its filter bar), for
them alone. Only node and edge ids, positions and filters are stored (a filter names a property
and the bounds or values the viewer chose), never a node's properties or any other part of a
result; it
changes neither the panel nor its query. Reading and writing need read access to the dashboard
and a panel of that id in its current version; anything else, a trashed dashboard included, is
`404 not_found`. The row goes with the user, organization and dashboard, with a member who leaves
the organization, and with a panel that a saved version no longer has. An entry for a node that
is no longer in the result rests until it is again.

```ts
interface PanelViewState {
  pinned: string[];        // node ids, at most 200, each 1 to 512 characters, each once
  selected: string[];      // the same bounds
  positions?: Position[];  // where pinned nodes were dragged to; at most 200, one per node
  hidden?: string[];       // node ids hidden from the view; the bounds of `pinned`
  hiddenEdges?: string[];  // edge ids hidden from the view; the same bounds
  released?: string[];     // nodes the panel pins (options.pinned) that this viewer released
  filters?: GraphFilterSet; // the viewer's own filters (0.8.4); absent, the panel's apply
  held?: HeldView;         // what they opened in a held result (0.8.7); absent, as the panel opens it
}
interface HeldView {
  levels?: GroupLevel[];   // at most 3, as in /graph/results/…/summary; absent, the panel's
  open?: string[];         // group ids whose nodes are drawn, at most 200, `g:…`, each once
  expand?: string[];       // group ids shown divided by their next level; the same bounds
  pulled?: string[];       // node ids pulled out of closed groups, at most 200
}
interface Position {
  id: string;              // a node id, as in `pinned`
  x: number;               // in the drawing's own units, finite, within 1e9 of zero
  y: number;
}
```

The four lists added in 0.8.1 are optional; an answer leaves out the ones that are empty, so a
state kept before them reads as it did. `filters` (0.8.4) is left out when the viewer set none;
an empty set (`{ "mode": "dim", "filters": [] }`) is kept, it means the viewer removed the panel's
filters.

| Route | |
|---|---|
| `GET /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/view-state` | the caller's `PanelViewState`; empty lists when none is kept |
| `PUT /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/view-state` | replaces it; all lists empty and no `filters` remove it; unknown fields, positions that are no numbers and lists beyond the bounds are `422 validation` (the field names the list: `pinned`, `selected`, `positions`, `hidden`, `hiddenEdges`, `released` or `filters`) |
| `DELETE /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/view-state` | `204`, also when none was kept or the dashboard is no longer readable |

A graph panel's own pinned nodes, saved with the dashboard for everyone from the panel editor,
live in its options: `options.pinned` is a list of `Position` with the same bounds (at most 200,
each node once), and `options.infoCard` names up to four properties per node label for the info
card (at most 50 labels). The server refuses other shapes with `422 validation`.

### Graph filters

The filter bar of a network or hierarchy panel (0.8.4, board Graph084, frames 8 to 10) filters
the loaded result in the browser: a number range, a list of text values or a time range on one
property of the nodes of one label or the edges of one type, "and" between filters, "or" inside a
value list. What does not match is dimmed (the default) or hidden. Filters never reach a data
source and never change a query. The same plain object is kept in three places: the panel's
options (`options.filters`, saved with the dashboard for everyone from the panel editor), a
viewer's view state (`filters` above), and the visualization options of a saved analysis
(Explore).

```ts
interface GraphFilterSet {
  mode: "dim" | "hide";           // one choice for the whole bar; "dim" when absent
  filters: GraphFilter[];         // at most `graph.max_filters` (default 20)
}
interface GraphFilter {
  id: string;                     // 1 to 64 of A-Z a-z 0-9 - _, each once in a set
  target: { kind: "node"; label?: string } | { kind: "edge"; type?: string }; // none: all
  property: string;               // a property key, or "@label", "@type", "@degree"
  keepMissing?: boolean;          // elements of the target without a value stay; true when absent
  condition:
    | { kind: "range"; min?: number; max?: number }  // both ends included, min <= max
    | { kind: "values"; values: string[] }           // at most `graph.max_filter_values` (default 200), each once
    | { kind: "time"; from?: number; to?: number; until?: string; format?: string }; // Unix ms, both ends included, from <= to
}
```

A time condition with `until` reads a lifetime: `property` is its start and `until` the property
of its end (a missing start is the beginning, a missing end "still alive"); an element matches
when its lifetime overlaps the range, and one that ends before it begins counts as without a
value.

A time condition (and a time bar source) with `format` reads numbers or text as times ("Als Zeit
lesen"): `unixSeconds`, `unixMillis`, or a pattern of at most 32 characters made of `YYYY`, `MM`,
`DD`, `HH`, `mm`, `ss` and the separators `. / - : , T` and space, with `YYYY`, `MM` and `DD` once
each, `mm` only with `HH` and `ss` only with `mm` (for example `DD.MM.YYYY`, `MM/DD/YYYY HH:mm`,
`YYYYMMDD`). Text is read on the wall clock of the viewer's time zone. Any other format is
`422 validation` naming the field (`...condition.format`, `...sources[i].format`).

The time bar (0.8.4, board Graph084, frames 2 to 7) sets the range of a time condition in the same
set ("one filter, two views"). Its own settings are kept next to the filters in the same three
places: `options.timeBar`, `timeBar` in a viewer's view state, and the visualization options of a
saved analysis.

```ts
interface GraphTimeBar {
  sources: {                      // at most 20, each once
    target: { kind: "node"; label?: string } | { kind: "edge"; type?: string };
    property: string;             // a point in time, or the start of a lifetime
    until?: string;               // the end of a lifetime
    changed?: boolean;            // a time of change (only for the difference), never with `until`
    format?: string;              // numbers or text read as times, as in a time condition
  }[];
  source: number;                 // the source the bar reads, an index into `sources` (0 without any)
  step: "auto" | "day" | "week" | "month" | "quarter" | "year";
  mode: "range" | "date" | "difference";
  a?: number; b?: number;         // the two dates of the difference, Unix ms, finite
  play: { kind: "window" | "grow"; speed: 0.5 | 1 | 2 | 4; end: "stop" | "loop" };
  followDashboard: boolean;       // the range is the dashboard's time range
}
```

Texts follow the filters' rules; unknown fields are refused, malformed is `422 validation` with
the field `model` (dashboards, analyses) or `timeBar` (view state). The histogram's bars and the
playback's speed are bounded by `graph.max_time_bins` (default 400) and `graph.min_play_step_ms`
(default 250) in the browser.

Texts (property, label, type, one value) take 1 to 200 characters without control characters;
numbers are finite; unknown fields are refused. The admin's limits `graph.max_filters` and
`graph.max_filter_values` (an organization may only lower them) apply to filters that are new or
changed against the stored version: saving a dashboard, a dashboard version restored, a library
panel, a saved analysis, a viewer's view state, and dashboards in provisioning files (plan and
apply). Filters kept before a limit was lowered stay readable and can
be saved again unchanged. Above the limits, or malformed, is `422 validation` with the field
`model` (dashboards, analyses) or `filters` (view state).

| Route | |
|---|---|
| `GET /orgs/{orgId}/graph/limits` | `{ maxFilters, maxFilterValues, maxTimeBins, minPlayStepMs }`, the limits in effect for the organization; every member may read them |

## Library panels

A panel kept once in a folder and shown by many dashboards. Rights follow the folder: reading
needs `dashboards:read` there, saving `dashboards:write`, deleting `dashboards:delete` (at the top
level the org-wide permission). A library panel in a folder the caller cannot see is
`404 not_found`, and lists leave it out. A library panel in a trashed folder is `404 not_found` on
every route and cannot be newly referenced until the folder is restored; dashboards that already
show it keep showing it.

```ts
interface LibraryPanelModel {                    // a panel without its place
  schemaVersion: number;                         // migrated on read like a dashboard
  type: string; title?: string; targets?: Target[]; transformations?: unknown[];
  options?: unknown; fieldConfig?: unknown; links?: PanelLink[]; timeFrom?: string; timeShift?: string;
}
interface LibraryPanel {
  id: string;
  folderId: string | null;                       // null at the top level or when the folder is hidden
  name: string;                                  // 1 to 100 characters
  model: LibraryPanelModel;
  version: number;
  uses: number;                                  // dashboards showing it that the caller may read,
                                                 // trashed ones included; others are not counted
  createdAt: number; updatedAt: number; updatedBy: string | null;
  access: { write: boolean; delete: boolean };
}
```

`id`, `grid`, `rowId`, `repeat` and `libraryPanelId` in a library panel model are `422 validation`
(field `model`): the dashboard decides where the panel goes. Saving checks `datasources:query` on
the data sources of new or changed queries, as for dashboards. Creating runs the panel option
checks of a dashboard write, and saving runs them when `type`, `options` or `fieldConfig` differ
from the stored content, so a library panel stored before a rule tightened can still be renamed,
moved or get new queries: `422 validation` on `model`, reason `dashboards.panel_options` with
`panel` (its title, else the library panel name) and `detail` (paths start at `model`, as in
`model.fieldConfig.defaults.decimals`). Library panels keep no versions, so there is no restore.
Audited as
`library_panel.created`, `library_panel.saved`, `library_panel.deleted`.

| Route | |
|---|---|
| `GET /orgs/{orgId}/library-panels?folderId=&q=` | `dashboards:read`; `Page<LibraryPanel>` by name |
| `POST /orgs/{orgId}/library-panels` | `{"name", "folderId"?, "model"}`, `201` |
| `GET /orgs/{orgId}/library-panels/{libraryPanelId}` | the `LibraryPanel` |
| `PUT /orgs/{orgId}/library-panels/{libraryPanelId}` | `{"version", "name", "model", "folderId"?}`: every dashboard showing it shows the new content. Moving needs `dashboards:write` on the new folder, and across a restricted folder `folders:permissions` on both (between the open tree and team spaces edit rights on both sides; out of a team space only maintainers of its team and org admins). Into a team space only while no dashboard outside it shows the panel (`409 conflict`). `409 version_conflict` |
| `DELETE /orgs/{orgId}/library-panels/{libraryPanelId}` | `204`; `409 conflict` while a dashboard (trashed ones too) shows it |
| `GET /orgs/{orgId}/library-panels/{libraryPanelId}/uses` | `{"items": [{"id", "title", "deletedAt"}]}`: the dashboards showing it that the caller may read; others are neither listed nor counted |

Purging a folder deletes the library panels in it; dashboards elsewhere that showed one show it as
deleted.
