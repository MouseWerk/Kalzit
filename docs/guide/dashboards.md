English | [Deutsch](de/dashboards.md)

# Dashboards

A dashboard is a page of panels, each showing the result of one or more stored queries. API:
[settings and dashboards](../api/settings-dashboards.md) and
[dashboard features](../api/dashboard-features.md).

![A dashboard in the dark theme](../screenshots/dashboard-dark.png)

## The dashboard list

**Dashboards** lists the dashboards you may open, in folders. Search by title, sort by title,
folder or last saved, and pick a folder in the tree on the left (**All dashboards**, **No
folder**). Folders can be created (**New folder...**), renamed and moved, and marked
**Restricted**: a restricted folder and everything in it is visible only to members with access
(see [Administration](administration.md#roles-and-permissions)). **Access...** on a folder or
dashboard decides who may use it beyond their role.

![The dashboard list](../screenshots/dashboards.png)

## Viewing a dashboard

The top bar names the dashboard in its breadcrumbs. Under it one quiet toolbar row holds:

- **Star** at the start: a favorite shows on your start page.
- The **variables** as a filter bar (see [Variables](#variables-and-filters)).
- On the right: the **time range** with its time zone, **Refresh** and **Share** as split buttons,
  **View**, **Edit**, and a **More** menu.

The panels take the whole width under the toolbar. **Share** copies the link and exports the
dashboard. **View** shows or hides the **Filter bar** and the **Annotations**, and starts **Kiosk
mode**, **TV mode** or **Full screen**.

**More** holds Settings..., History, **Dashboard info** (folder, version, last saved, tags, number
of panels, time zone), **Pin to sidebar**, Access..., Team and visibility, Save as..., Create
report... (and the dashboard's reports once there are some) and Delete...; what you see depends on
your rights. On a phone the toolbar takes two rows and More also holds Edit and the entries of
View.

A panel's actions sit in a menu button in its title bar and appear when you point at the panel or
reach it with the keyboard: its links, view alone, **Annotate**, **Inspect**, export, **Save
image (PNG)**, **Edit**, **Duplicate**, **Copy to...** and **Delete**. **Inspect** shows the result's size, the executed
query and the server's notes and warnings, and says when the result was cut off at the data
source's row limit.

## Edit mode

Press **Edit** (needs write access). An **Editing** tag follows the dashboard's name, and the
toolbar shows **Settings**, **Finish editing** (it asks first when something changed) and
**Save dashboard**.

- Drag a panel by its title to move it, or use the arrange button and the arrow keys (Shift and
  arrows resize). Rows move by drag or with the up and down arrows.
- **Add** in the toolbar opens what you can add; see below. **Add panel or row** at the end of
  the canvas opens it too.
- Click a panel to select it: its inspector opens over the right side of the canvas (title,
  layout, data, display, behavior, library). **Escape** or its close button closes it.
- Shortcuts for the selected panel (or the one whose card has focus): **E** opens it in the
  editor, **Ctrl+D** duplicates it, **Ctrl+C** copies it, **Ctrl+V** pastes the copied panel (in
  this or another dashboard of the same organization) and **Delete** deletes it (on a Mac, Cmd instead of
  Ctrl, and Backspace deletes too). Duplicating, pasting and deleting offer
  Undo. The keys do nothing while you type in a field or a query editor.
- In the inspector, **Override time range** switches on a time range and shift of the panel's own.
- **Save dashboard** shows what you changed, in words under **Changes** (each with new, changed
  or removed, and for a panel which parts: queries, query options, steps, options, ...) or line
  by line under **As JSON** (added lines with `+`, removed ones with `-`). It asks for an optional
  message (up to 500 characters) that appears in the history. Every save is a new version, and
  you stay in edit mode. Changing the time range or a variable's value while editing only
  changes what you see; when they differ from the saved ones, the save dialog offers **Save the
  current time range as the dashboard's default** and **Save the current variable values as
  defaults**. Unticked, the saved defaults stay. **Save as copy...** keeps the saved dashboard as
  it is and makes a new one of your changes.
- **Finish editing** with unsaved changes asks whether to **Save**, **Discard** them or keep
  editing. If someone else saved in the meantime, a conflict dialog compares **Your changes** with
  **Saved by others in the meantime**; you can keep editing, discard yours and open theirs,
  **Save mine as a copy...** (both stay), or **Save mine as the newest version**.

![A dashboard in edit mode with its Add popover](../screenshots/dashboard-edit-dark.png)

### The Add menu

In edit mode **Add** offers (search with "What do you want to add?"):

| Entry | What it adds |
|---|---|
| Visualization | A new panel; a picker shows each type with a drawing and offers the types that fit first |
| Row | Groups panels, can be folded and repeated |
| Text | Markdown, notes, links |
| Library panel | A shared panel, the same everywhere |
| Paste copied panel | The panel copied with Ctrl+C, shown once one was copied |
| Variable or filter | A choice in the filter bar |
| Annotations | Mark events from a query |
| Link | To other dashboards or pages |

## Rows

A row groups panels under a title and can be folded. **Add row** creates one; a panel joins a row
through its **Row** setting in the panel editor ("Outside every row" leaves it out). Removing a row
keeps its panels. A row can repeat for each value of a variable that allows several values: the
row with all its panels is shown once per selected value.

## The panel editor

Adding and editing a panel opens a page of its own with an address you can reload or share
(`.../panels/<id>/edit`, `.../panels/new`).

![The full-page panel editor](../screenshots/panel-editor-dark.png)

- **Bar on top:** **Back to dashboard**, the time range, refresh, **Discard**, **Apply** and **Save
  dashboard...**.
- **Preview** on top, with a **Table view** toggle.
- **Queries** and **Steps** in tabs below. Each query has a data source, can be folded,
  duplicated and hidden (a hidden query stays with the panel but does not run). Run with
  Ctrl+Enter, the run button, or by leaving a changed query. Steps are described in
  [Calculated fields and statistics](calculated-fields.md).
- **Options** on the right, in groups you can fold: the **Visualization** first, then the panel's
  title and its visualization options, **Field options** and **Links, repeat and time**. See
  [Panels](panels.md).
- Drag the separators or move them with the arrow keys; the editor remembers their place.
- Back, **Apply** and Esc keep the change in the dashboard until you save it. **Discard** (and the
  browser's back button) leaves the panel as it was, after asking when something changed. A new
  panel joins the dashboard only on Apply or Save. A reload keeps your unsaved changes.

![The steps tab with a moving average and a trend line](../screenshots/panel-editor-steps-dark.png)

Under **Links, repeat and time** a panel gets its place (row), **Repeat for each value of** a
multi-value variable (side by side or below each other, at most so many per line) and **data
links** shown in its header with variables such as `${name}` filled in.

**Query options**, a row above the queries, say in one line what is set while folded:

- **Maximum data points** per series (empty: Auto, 1,000). Fewer points are faster and coarser.
- **Smallest interval**, such as `30s`: `$__interval` is never finer. Set it to the spacing your
  source measures at. Below the fields the editor shows the interval that results, such as
  "6h ÷ 1,000 points = 22s, raised to the smallest interval".
- An own **time range** such as `now-24h` and a **time shift** such as `1d` or `1w` to compare
  with an earlier period (they were under Links, repeat and time before).
- **Cache time**, such as `5m`: how long the query cache keeps the panel's answers. It applies only
  to sources with a cache and never longer than the source sets.
- **Hide time note in the panel header**: the header no longer names the own range or shift;
  Inspect still shows it.

The server applies the points, the interval and the cache time to the saved panel for everyone
who views it, in exports, reports and shared links too.

Changing a query needs query rights on its data source; without them you can still rename,
arrange and restyle the panel.

## Variables and filters

Variables let viewers change values in every query, such as a region. Add one with **Add
variable** in the dashboard settings or the Add menu. Kinds:

- **Fixed values**: a comma-separated list.
- **Free text**: a text box.
- **Time intervals**: a comma-separated list of intervals such as `1m, 10m, 1h`, chosen like fixed
  values; queries get the interval as text.
- **Constant**: one fixed **Value** that queries use as `$name`. It does not appear in the filter
  bar and viewers cannot change it.
- **Values from a query**: the first column of the result becomes the list. For a graph or
  document source, **Values from** says what becomes the list instead: **Nodes** or
  **Relationships** (a property, optionally only those with a label or type; empty takes the id)
  or **Documents** (a field path such as `customer.id`; a list gives one value per entry). A
  **Shown name** names each entry. The result itself keeps its shape; this is the visible step
  that turns it into values. The query reads at most 10,000 rows, nodes or documents, and
  repeated values count among them, so let the query return each value once (`RETURN DISTINCT`
  in Cypher, a `$group` stage in MongoDB) when there are more records.

  Below the query: a **Regex** keeps only matching values (named groups `text` and `value` take
  the shown name and the value apart, as in `/(?<text>.+)-prod/`), **Sort** orders them (A to Z,
  Z to A, by number, or ignoring case), **Refresh** reads them **On load** or **On new time
  range**, and **Fixed extra values** (`name = value`, separated by commas) follow the query's.
  The **Preview of the values** shows the list as the bar will, with the shown name left and the
  value right, and says how many values the regex left out.

  On a Prometheus source, **What to query** offers helpers instead of a typed query: **Label
  values** (a label, optionally only from a metric and a label filter such as `env="$env"`),
  **Label names**, **Metrics** (optionally only names matching a regex) and **Query result** (one
  line per series of a PromQL query). The **Query behind it** shows the helper as other tools
  write it, such as `label_values(up{env="$env"}, job)`. **Own query** goes back to typed PromQL.
- **Data source**: switches the source of every panel query whose data source is `$name`. Pick
  the **Kind of data source**, the **Data source on opening** and, optionally, a regex the
  source names must match. The filter bar lists each person only the sources they may query;
  everyone without a pick sees the default.
- **Ad hoc filters**: chips of field, comparison and value in the filter bar, which narrow every
  stored query of the chosen data source. **Add filter** opens a small editor; a click on a
  chip's field, comparison or value changes only that part, and each chip has its own remove
  button. Viewers may set filters too: they only narrow what the dashboard shows. Prometheus and
  Loki compare labels (`=`, `≠`, matches, does not match), Elasticsearch and OpenSearch take every
  comparison, SQL queries take `=`, `≠`, `<` and `>` where the query writes `$__filter` in its
  `WHERE` clause. A dashboard has at most 20 filters. When a panel runs on another source than
  the filters belong to (through a data source variable), it says “Ad hoc filters do not apply
  here”. Public pages show only how many filters are set.
- **Switch**: on or off in the filter bar, sending its **Value when on** or **Value when off**.

The **Dependencies** tab next to the list of variables shows which variable needs which (the
load order from left to right), where each is used (panels, rows, links, annotations, other
variables), and what is unused, in a cycle, or used but not defined. An unused variable can be
removed there, a missing one created.

Options: a **Label**, **Allow several values**, **Allow typed values** (the bar then takes a value
outside the list), and a **Value when the dashboard opens**. **In the variable bar** shows **Label
and value**, **Value only**, or hides the variable (**Hidden (the value still applies)**). Fixed
values and values from a query can **Offer “All”**: it stands first in the list and the dashboard
opens with it unless you untick **Open with “All”**. “All” sends every value as a list, so write
`IN ($region)` in SQL and `=~"$region"` in PromQL; with a **Custom value for “All”** (such as `.*`
or `%`) exactly that one value goes to the source instead, also as a parameter. Above 1,000 values
only the custom value works. Panels and links that use a variable from a query at “All” wait until
its values are there, and show the error of its query when it fails. Share links and reports keep
“All” as it is and read the values each time they run. Choices in the filter bar keep a minimum
width, so a shorter value does not move the variables after it. The arrow buttons under a variable
move it up or down (the filter bar shows them in this order), and **Duplicate** adds a copy right
below it under a free name. Names use letters, digits and underscores. Queries use a variable as
`$name` (MongoDB pipelines write `"${name}"`); it never changes the query's structure: SQL, Cypher
and MongoDB get it as a parameter, PromQL, LogQL, InfluxQL and Lucene as escaped text. The
variables appear as the filter bar in the toolbar. A multi-value variable is a list box where Ctrl
or Shift with a click, or Space, picks more. Panels and rows can repeat per selected value.

### Variables across result shapes

A variable does not care which shape set it or which shape reads it. A click on a MongoDB
document (document explorer or card), a table row or a graph node can set it (the panel's
**Clicking ... sets** option), and every panel that uses it runs again: a Cypher panel reads it
as `$customerId`, a TigerGraph query as its declared parameter of that name, SQL as a parameter.
So a click on a customer document can show that customer's relationships in a graph panel:

```
MATCH (c:Customer {customerId: $customerId})-[r]-(m) RETURN c, r, m
```

Values always travel as parameters, never as text in a query, so text with quotes stays one
value. A value set by a click is text; when a Cypher property holds numbers, compare with
`toInteger($customerId)`. GSQL takes variables only as declared parameters: writing `$name` into
GSQL code is refused with a hint. A dynamic label or property key in Cypher (`n:$($label)`,
`n[$property]`) takes only a **Fixed values** variable, whose values the dashboard lists. A click on a value that a fixed-values
variable does not offer leaves it as it is and says so.

## Time range and time picker

The time range button opens the picker.

![The time picker](../screenshots/time-picker-dark.png)

- **Quick ranges** with a search box: last 5 minutes to last 5 years, today so far, yesterday, day
  before yesterday, this week, month and year so far, previous week, month and year, and fiscal
  quarters and years. **Recently used** lists your last ranges in this browser.
- **Absolute time range**: From and To as text, relative like `now-6h`, `now-7d` or `now/d` (start
  of today), or a date and time like `2026-10-20 08:00`, or picked on a calendar. The picker names
  the time zone the times are in.
- Buttons beside the range move it back and forward by its own length and zoom out to twice its
  length. Relative ranges stay relative where they can.
- **Refresh** runs all queries now; its menu sets automatic refresh (every 5 seconds up to every
  day, from the dashboard's list of intervals) or **Live**, see below.
- **Share** > **Copy link with time range** copies a link that opens the dashboard with the range.

Keyboard shortcuts (not in text fields): `t` then Left or Right moves the range, `t` then `z`
zooms out, `t` then `c` copies it and `t` then `v` pastes a range. They also work in the panel
editor. On German keyboards the keys are the same.

**Settings** > **Time options** (needs edit rights): a time zone and first day of the week for
everyone who opens the dashboard (or each viewer's own), the month the **fiscal year starts in**,
a **now delay** that leaves out the newest, still incomplete data (such as `1m`), the **refresh
intervals** to offer, and a **shared cursor** (off, crosshair, or crosshair and tooltip) that shows
the pointer's time in every time series panel.

## Live updates

**Refresh** > **Live** (German: **Live**) lets the server push new results to the panels instead
of the browser asking again and again. The button beside **Refresh** then reads **Live**, and the
automatic refresh rests while live is on. API: [live updates](../api/live.md).

- Only panels on screen follow live results; a panel scrolled out of view stops and starts again
  when you scroll back. Each panel keeps its visualization: a table stays a table, documents stay
  documents, a graph stays a graph.
- A small text in each panel's title bar says how it stays current, with the details in its
  tooltip: **Live** when the source reports changes (MongoDB with change streams), **Live, every
  30s** when the queries run again at an interval (SQL, metrics, search, graph and file sources,
  and every range that ends now). The interval is the refresh interval you chose before, at least
  5 seconds, else 30 seconds. The tooltip also says why a MongoDB query polls, for example when
  the source already watches as many queries as it allows, or when results would take more
  memory than the server allows.
- **Live stopped** (German: **Live beendet**) means the server ended the panel's live updates,
  for example because you lost access to the data; the tooltip says why. Turn live off and on to
  try again.
- **Pause live updates** (German: **Live-Aktualisierung pausieren**) in the same menu holds the
  panels on their last results, each saying **Live paused**; the automatic refresh stays off too.
  **Resume live updates** goes on. Live also pauses by itself while the browser tab stays in the
  background and resumes when you come back.
- A panel scrolled out of view keeps its live updates for a moment, so scrolling past does not
  stop and restart them.
- When the server restarts or the connection drops, Kalzit reconnects by itself, waiting a little
  longer after each failed attempt. When your session ends, live stops until you sign in again.

A range that ends now (like the last 6 hours) moves with every run; a fixed range stays as it is.
Live is a choice of this view of the dashboard and is not saved with it.

![A dashboard with live on: the refresh button reads Live and each panel says how it stays current](../screenshots/dashboard-live-dark.png)

## Annotations

Annotations mark points or spans in time on every time chart.

- Add one with Ctrl+click on a chart, the `A` key, or **Annotate** in the panel menu. Give a text,
  tags (comma-separated) and optionally an end time to span a period. Editing needs
  `annotations:write` or write access to the dashboard.
- **Annotation queries** (Add menu > Annotations) add marks from a data source: each row of a
  table result becomes an annotation; the first time column is the time, `timeEnd` ends a span,
  `text` (or the first text column) is the text and a `tags` column holds the tags. Each query has
  a name, a colour and can be turned off. Annotations from queries are changed in their data
  source, not in Kalzit.
- The **Annotations** tool in the column shows or hides them.

## Links

**Links** appear under the dashboard's title. A link goes to an **Address** (starting with
`https://`, `http://`, `mailto:` or `/` for a page of this server, variables such as `${name}`
allowed) or lists **Dashboards with a tag**. Add tags to a dashboard in its settings (comma
separated). Links can open in a new tab. Data links on panels work the same way. Document and
graph panels also take links on a field or property, filled in with its value (see
[Data links](panels.md#data-links-from-fields-nodes-and-edges)). A dashboard address can carry
starting values for its variables: `/dashboards/<id>?var-region=eu` sets `$region` to `eu`.

## Library panels

A library panel is kept once in a folder and shown by many dashboards; a change shows on every one
of them. Rights follow the folder.

- Make one from a panel: **Make library panel...** in the panel editor.
- Add one to a dashboard: Add menu > **Library panel**.
- **Dashboards** > **Library** lists them, with how many dashboards use each and which. A library
  panel that dashboards still show cannot be deleted.
- Saving a change asks for confirmation ("shown by N dashboards"). **Keep as a panel of this
  dashboard only** unlinks it.

## Dashboard settings

**Settings** opens the dashboard's settings as a page with sections: **General** (title, tags,
default refresh, the **Folder**, and **Delete...**, which moves the dashboard to the trash after
asking and is shown only to people who may delete it), **Variables**, **Annotations**, **Links**,
**Time options**, **Access**, **Versions** (the history, with compare and restore) and **JSON**.
A new folder applies on **Save...**, together with the other changes.

![Dashboard settings in edit mode: the sections on the left and the variables of the dashboard](../screenshots/dashboard-settings-dark.png)

## Versions and history

Every save is a version. **More** > **History** (or the History tool), and **Settings** >
**Versions**, list them with date and message, **Compare** shows the changes from a version to the current one, and **Restore...** saves
an older version again as the newest. The server keeps a limited number of versions and removes
the oldest beyond it. Restoring checks the options of panels edited since; a version whose options
today's rules refuse cannot be restored once such a panel has changed.

## Trash

**Delete...** moves a dashboard to the **Trash** (**Dashboards** > **Trash**), from where it can
be restored; a folder takes its contents with it. **Delete for good...** removes it with all its
versions and cannot be undone. Only members who may delete dashboards see the trash. A dashboard
in the trash is read-only until restored.

## Export, import, copy

- **Share** > **Export as JSON** downloads the dashboard model; **JSON model...** shows and, in
  edit mode, edits it (the server checks it before it replaces your changes).
- **New** > **Import dashboard** takes a file or pasted JSON, checks it, and asks for the folder
  and a mapping of its data sources (matched by kind and name, which you confirm).
- **Copy to...** in a panel's menu copies the panel to another dashboard you may change; **Save
  as...** saves the dashboard as a new one.

## Team spaces and team ownership

A **team space** (Team-Bereich) is a folder at the top of the tree that belongs to one team. Only
the team sees it; its members work in it with their role (an editor edits, a viewer reads).
Team admins of a team and admins create one with **Create team space**. The tree marks team spaces
and team folders with the team icon and the team's name. To let another team in, open **Access...**
on the space or a folder in it and give that team **Can view** or **Can edit**.

**Team and visibility** on a folder or in a dashboard's **More** menu gives it an **owner team**
(Eigentümer-Team) and sets its **visibility** (Sichtbarkeit):

- **Everyone with access reads it, only the team edits it**: other members can open it but not
  change, delete or share it (grants still can).
- **Team only**: nobody outside the team sees it.

Who may change this:

- Content of your own team: its editors (for dashboards) and team admins (for folders).
- Content without a team, or another team's: whoever manages the folder's access (admins, or an
  admin grant on the folder).
- A team space's owner and visibility: admins only.
- Inside a team space, content belongs to that space's team; only admins hand it to another team.

Moving content out of a team space (into the shared tree or another team's space) is for
team admins of the team and admins; editors move within the space. Each such move is recorded in
the audit log. Another team's content goes into a team space only through admins, and a library
panel kept in a team space shows on dashboards outside it only when the team's team admins or
admins put it there.

If you make a folder or dashboard **Team only** for a team you are not in, you keep access to it
through a grant in your name. That grant stays when your teams change; remove it under
**Access...** when it is no longer needed.

The team you work in shows below the organization's name in the workspace card at the top of the
sidebar. In its menu, pick one of your teams or **All areas** (Alle Bereiche): with a team, the
Dashboards page shows that team's space first and leaves out other teams' spaces (unless they were
shared with you or your team), and the start page lists follow. When the list there comes up empty,
it says so and offers **Show all areas**. Until you pick, members work in their first team; admins,
owners and server admins see all areas, also after joining a team. For them a team only puts its
space first and decides where new dashboards go: they keep seeing every team's space and every
restricted folder.

Admins see and manage every team space. Each time they open or change another team's space,
team-only content or a restricted folder through their admin rights, the audit log records it.

## Sharing and access

Within an organization, **More** > **Access...** gives users, teams or roles access to a dashboard
beyond their role (**Can view**, **Can edit**, **Can manage**). It needs the `dashboards:share`
permission or manage access. Folders work the same way and pass access to their dashboards and
subfolders.

**Share** opens the share dialog: **Link in the organization**, a **Public link** for people
without an account, and a **Snapshot** of the panels' results. Public links and snapshots need the
`dashboards:public` permission and the server switch; see [Sharing](sharing.md).

Viewers run only the stored queries of a dashboard they may read; free queries need
`datasources:query` (editor and up).

## Kiosk, TV mode, full screen, playlists

- **Kiosk mode** shows the dashboard alone, without the app around it: no sidebar, toolbar,
  filter bar or panel menus. Moving the pointer, a touch or a key brings up one button, **Leave
  full screen**.
- **TV mode** is the same with the dashboard's toolbar on top; it hides after 4 seconds without
  input and comes back with the pointer, a touch or a key.
- Start either from **View** > **Kiosk mode** or **TV mode** (in edit mode from **More**), or open
  the dashboard's address with `?kiosk=kiosk` or `?kiosk=tv` added, for example
  `https://kalzit.example.com/dashboards/<id>?kiosk=tv`, which a wall screen can keep as its start
  page. The time range (`from`, `to`) can go in the same address.
- In both modes the search and the command palette stay closed; `?` still shows the shortcuts.
  The screen needs a person signed in who may read the dashboard, and it stays signed in only
  within the server's session limits.
- A single panel can be shown alone (**View** in its menu) or in **Full screen**. Esc leaves a
  panel shown alone first, then kiosk or TV mode.
- **Playlists** (**Dashboards** > **Playlists**) show dashboards one after another: a name, the
  time per dashboard and entries that are dashboards or tags. Play one for a wall screen;
  everyone sees only the dashboards they may open. Editors create and change playlists.

## Pinning and starring

- **Star** a dashboard from its page or its card on the start page; favorites are listed on the
  start page. Starring is personal.
- **Pin** a dashboard to the sidebar (**More** > **Pin to sidebar** on the dashboard, or **Pinned** >
  **Pin dashboard** in the sidebar). Pins are personal, per organization, kept in your own order
  (**Move up**, **Move down**, **Unpin**) and limited to 10; once 10 are pinned the sidebar says
  so.
- Set a **Start dashboard** on your account page to open it when you enter Kalzit; **Home** still
  shows the start page.
