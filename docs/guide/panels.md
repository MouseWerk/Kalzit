English | [Deutsch](de/panels.md)

# Panels

A panel turns the result of its queries into a visualization. Every result has one of four
shapes, and a panel says which shapes it understands:

| Shape | Typical source | Panels |
|---|---|---|
| `frame` (table, time series) | SQL, Prometheus, CSV files, search aggregations | Time series, Stat, Gauge, Bar gauge, Bar chart, Table, Pie chart, Histogram, XY chart, Trend, Heatmap, State timeline, Status history, Map |
| `documents` | MongoDB, JSON files, HTTP JSON, search hits | Document explorer, Schema, Field distribution, Document card, Map |
| `graph` | Neo4j, Memgraph, TigerGraph | Network, Hierarchy, Paths, Map |
| `trace` | Tempo, Jaeger | Trace ([Traces](traces.md)) |

**Text** needs no query.

In the panel editor the **Visualization** picker shows each type with a small drawing and a short
description, and offers the ones that fit the result first; **Show N more that do not fit this
result** lists the rest. Documents become a table only through an explicit step (see
[Documents as a table](calculated-fields.md#documents-as-a-table)); nothing is converted behind your back.
How panels are placed, edited and saved is on the [Dashboards](dashboards.md) page.

![Text, grouped bar chart, bar gauge and pie panels](../screenshots/dashboard-panels-light.png)

## Options every panel has

**Field options** (for frame panels) are set for all fields and can be overridden per field or
series. They are grouped as:

- **Unit and display**: **Unit**, **Decimals**, **Display name**, **Text for no value**.
- **Min and max**: empty follows the data.
- **Thresholds**: see below.
- **Value mappings**: see below.
- **Color**: see below.
- **Table cells**: table only.
- **Overrides**: see below.

### Units

The **Unit** menu is grouped: General (number without unit, short, percent 0 to 100, percent 0 to
1, parts per million), Data (bytes binary and decimal, bits), Rates (bytes, bits, operations,
requests per second, requests per minute), Durations (nanoseconds to days), Currency, Energy and
electricity (watt, watt-hour, volt, ampere, hertz), Temperature (Celsius, Fahrenheit, Kelvin) and
Date and time (date and time, ISO 8601, time from now). **From the data source** keeps the unit
the source reports; **Custom suffix...** writes your own text after the value. Units typed by hand
in older panels stay a plain suffix. **Decimals** empty picks a sensible number per value.

### Thresholds

Thresholds are steps with a colour. **Add thresholds** creates a base ("below every step") and
**Add step** adds a **From** value with a colour. **Steps are** either absolute **Values** or a
**Percent between min and max**. Time series can **Show in the chart** the thresholds as **Lines**,
**Areas** or both. Stat, gauge, bar gauge, table cells and the colour scheme **By threshold** use
the steps to colour values.

### Value mappings

Replace what is shown for a value. **Match** by **Value**, **Range** (From, To) or **Regular
expression** (RE2 syntax: no lookaround or backreferences), then **Show as** a text and a colour.
The first mapping that fits a value decides. A dashboard with an invalid pattern is not saved, and
the message names the panel.

### Colours

Under **Colors**, the **Color scheme**:

| Scheme | Effect |
|---|---|
| Palette (Kalzit default) | One palette colour per series, in series order |
| One color | The same colour for every series |
| By threshold | Lines and values take the colour of the threshold step their value is in |
| Ramp green-yellow-red, blue, gray | A ramp from the first series to the last |

For each series (the first few; the rest through **Overrides**) pick a colour, a line style and an
opacity. A colour is a palette colour, a tone (OK, Warning, Critical, Neutral) or **Custom color**
as `#rrggbb`; a custom colour stays the same in light and dark theme, and the editor shows its
contrast to the panel and warns when it is too low for lines (3:1).

### Overrides

**Add override** sets options for some fields only: match **With the name** or **Matching a
regular expression**, then any option. A later override wins over an earlier one; **Clear a
default for these fields** shows the option as if the defaults had not set it.

## Time series

Values over time as lines. Options: **Tooltip** (Nearest series, All series, Hidden; sorted by
the value at the pointer, zeros hidden, a largest width and height), **Legend** (shown or not, List
or Table, Below or Right, a width beside the chart, **At most** a number of series with "show all"
for the rest, and up to six **Values** per series), **Series names** (label names in double braces,
such as `{{job}} on {{instance}}`), the **Axes** and the **Graph style**.

The legend's values are calculated over the visible time range: Last, Min, Max, Mean, Total;
First, Difference, Change in %, Range; Median, any percentile (p1 to p99), Standard deviation,
Variance; Count, Distinct values, Gaps; and Last or First row (the exact newest or oldest row, empty
when it is a gap) and Time of the max. Last and First skip gaps. The list
shows the first two, the table shows each as a column and sorts by a click on its heading.

**Axes**: placement Auto (left; a field with a second unit gets the right axis), Left, Right or Off,
a label, a fixed width, grid lines (Auto: only from the left axis), the axis color (text or like the
series) and line, the **Scale** linear, logarithmic (base 2 or 10) or **Log around zero** (linear
near zero, logarithmic beyond, negative values too), zero in the middle and a soft minimum and
maximum, which the axis reaches at least and grows beyond. An override sets them for one field,
such as a second axis on the right. A logarithmic scale cannot draw values of zero or below: the
chart says how many points it left out. Bar charts and histograms take the same axis options for
their value axis.

The **Graph style**:

- **Draw as**: lines, bars or points.
- **Line interpolation**: linear, smooth, step before, step after. **Line width** (0 to 10 px) and
  **Line style** (solid, dashed, dotted).
- **Fill**: none, solid or hatched, with **Fill opacity** and a **Gradient** (fading, hue, or a
  scheme from the thresholds).
- **Show points**: when there is room, always, never, with a **Point size**.
- **Connect gaps**: never, always, or up to a duration; **Break line after** a duration.
- **Stack series**: off, normal or percent (100 %), in **Stack group**s; positive values stack
  upward and negative values downward.
- **Bar alignment** and **Bar width** (10 to 100 % of the room between two points).
- **Comparison series**: drawn muted and dashed.

Every graph option can be set per series through an override. A panel with one series draws in a
quiet look: a light line on dark (dark on light), 2 px, smooth, with a fading hatch beneath.
For the older look (1 px, straight, unfilled), set line width 1, linear interpolation and fill none,
and pick a series colour under Color. Left and right arrow keys read out the values at a point in
time.

![Time series graph styles](../screenshots/graph-styles-light.png)

## Stat

One big number per field with an optional trend line. Options: **Value** (Last, Mean, Minimum,
Maximum, Sum), **Color** (None, Value, Background), **Trend** (None, Line with area), **Text**
(Automatic, Value, Name and value, Name).

## Gauge

A value on a dial between min and max, with **Show threshold markers**.

## Bar gauge

Values as filled bars. **Style**: **Bar** or **Lit cells**. A result with a name and a value per
row shows one bar per row; otherwise every field becomes one bar, reduced with **Value**. Options:
**Value** (in the text colour, in the bar's colour, hidden), **Names** (before the bar, above it,
hidden), orientation.

## Bar chart

One bar per row, grouped by field. Options: **Orientation** (Horizontal, Vertical), **Category
names** (as many as fit, hidden), **Show values on bars**, legend. A bar chart of one series takes
the quiet monochrome look of the time series. Only the first rows are drawn when there are many;
the panel says so.

## Table

Every row and column, sortable by clicking a header. Options: **Column filters** (text, or `>`, `<`,
`=` and `!=` on numbers), **Show in pages** with **Rows per page**. Under **Table cells**, per
column or field: **Cell display** (Value, Colored text, Colored background, Gauge, Link), a **Link**
(web address, email address or path on this server; `${__value}` is the cell's value) and **Column
width (px)**. **Clicking a row sets** a dashboard variable to the row's value in **Column for the
variable** (the name the header shows, or the field name; empty takes the first column); that
cell becomes a button, so the keyboard reaches it too.

**Footer** adds a row at the bottom that stays in place while you scroll: one calculation per
column, such as **Total**, **Mean**, **Count** (shown as "4 of 2,000 rows"), **Min**, **Max**,
**Median**, **p95** or **First** and **Last** (which skip empty cells; **First row** and **Last
row** do not). **All number columns** sets one calculation for every number column, **Per
column** sets or overrides it for a column. **Calculates over** all rows of the query or only the
rows the column filters keep; a line under the table always says which, and "over the N rows
loaded" when the query's row limit cut the answer. Sums, means and percentiles carry the
column's unit; counts and the variance are plain numbers. Imported Grafana tables keep their
footer's first calculation; where Grafana calculates differently (its counter-aware delta, the
population spread, a row count), the import report says so.

## Pie chart

**Shape** Pie or Donut. **Labels** None, Percent, Name or Value; **Label position** On the slices
(a slice too small for its label leaves it out; the legend and tooltip still show it) or Beside
the circle. The legend table can list the value, the share or both. **Value** reduces fields to
slices when every field becomes one.

## Histogram

How values are spread over equal buckets. Options: **Buckets** (count; empty picks a number from
the data amount), **Bucket size**, **Count all fields together**.

## XY chart

Two number fields against each other, a point per row: basket against delivery time, price
against lot size. **Mapping**: **Auto** takes the first number field as X and every further one
as a Y series; **By hand** takes the **X field** and **Y field** you choose. **One series per
value of** a field gives each value its own colour, up to 8; more values are put together as
**Others**. **Size by** a number field scales the points between **Point size from** and **to**;
**Color by** a number field colours them from light to dark, with the scale above the chart.
**Show**: Points, Lines (joining a series' points in the order of X) or Both, and the **Point
opacity**.

The chart reads tables as they are: documents and graphs need the step **Project into a table**
first. It draws up to 12,000 points; above that it draws an even sample, says how many of all it
shows (the axes cover all of them) and offers **Show as density**. Drag a rectangle to zoom in,
**Reset** or a double click to go back; the view is not saved. The arrow keys walk the points in
the order of X, and the readout names the row's fields.

## Trend

A time series without time: the X axis is a number field with ascending values, such as an
account's age in days, a level, a quantity or a calendar week. **X field**: Auto takes the first
number field whose values ascend; all other number fields are series, drawn as in the time
series (**Graph style**, axes, legend and tooltip). The panel never sorts or groups by itself.
When X falls back, it says in which row and offers the step **Sort**; when an X value repeats,
the step **Group** with the mean; when X is text, the bar chart. **Show as XY chart** takes the
rows as they are. The buttons are in the panel editor, the hint on the dashboard explains.

## Heatmap

Density over time in coloured buckets. **Buckets**: **Count the values** (with **Time buckets**
and **Value buckets**) or **One field per bucket**. **Color scale**: Linear or Square root.

## State timeline and Status history

State timeline: states over time as coloured stretches, also over several queries. Status history:
the status per point in time as a grid of cells. **Color known state words** colours values such as
ok, up, healthy, success and passed as good; warning, degraded and pending as warning; and down,
error, failed, failure and critical as critical.

## Map

Places on a map, drawn over country and region outlines that ship with Kalzit: by default the map
needs no network and asks no map service. It reads rows, documents and graphs as they are.

- **Layers**: up to four, the top one in front. **Points** draw places, sized and coloured by a
  number field (**Size by**, **Point size from / to**, **Colour by**: single colour, a light to dark
  scale or the panel's thresholds); near points are bundled into a circle with their count, a
  click zooms in. **Areas** fill countries by their code with the value's step of the scale or
  its threshold tone; several rows of one country are added up.
- **Place from**: **Coordinates** (two number fields in decimal degrees, WGS 84, or one point or
  GeoJSON point field), **Geohash** (one text field; the point stands in the middle of the cell,
  as Elasticsearch and OpenSearch return bundled places) or **Look up** (ISO 3166 country code
  with two or three letters; the point stands in the middle of the country). **Auto** finds the
  fields by their names.
- **Reads**: every query, or one result by its position.
- Rows without a place are never dropped silently: the status line counts them, the strip at the
  bottom left lists each with its reason (no coordinates, latitude outside -90 to 90, no geohash,
  code not found), and the table view shows them too. A code no country has is named with the
  country it probably means ("UK: did you mean GB?"); in the panel editor one click adds the pair
  to the layer (**Code pairs**).
- Dragging moves the map, the wheel and the buttons zoom, **Fit to data** returns to the fitted
  view. With the focus on the map the arrow keys read the places from west to east, plus and
  minus zoom, 0 fits. **Map / Table** shows the same places as a table.
- **Map images** (tiles from a map service) are off until a server administrator sets a source
  under **Settings > Map** (see [Administration](administration.md#map)). Then the pictures
  lie pale under the layers and the source's attribution stands in the corner. Your browser asks
  only Kalzit for them, never the map service. When they do not load, the map draws the outlines
  and says so; your data is complete either way.

## Text

Text or Markdown (**Format**: Markdown or Plain text) in **Content**, with dashboard variables as
`$name` or `${name}`. HTML is shown as text.

## Documents panels

For `documents` results (see [Explore](explore.md#documents)):

- **Document explorer**: every document as a tree with the type of each value. Select a value to
  copy its path or filter by it; arrow keys move through the tree. **Clicking a document or value
  sets** a dashboard variable: to the value at **Field path for the variable** in the clicked
  document (`customer.id`), or, without a path, to the clicked value (a whole document gives its
  `_id`). Enter on a row and the **Set $name** button do the same.
- **Schema**: every field path with its types and **Coverage**, marking fields missing in some
  documents or with mixed types; **Only outliers** narrows the list.
- **Field distribution**: how the values of one field (a path such as `items[].price`) are spread,
  with the most common values. For MongoDB the database counts the whole result, so the numbers
  say **Across all N documents of the result** even when only a page of it is loaded; for other
  sources they count the loaded documents and say **Across the N loaded documents**. A field with
  a dot in its name (`preis.netto`) is counted as that field.
- **Document card**: one document readably, field by field, paging through the rest; **Title
  field** names the card. With **Clicking a value sets**, each value is a button that sets the
  variable to the value at the field path in the shown document, or to the clicked value.

When a source has more documents than a panel shows (**The source has more.**), **Load more
documents** under the panel appends the next ones, for MongoDB, Elasticsearch and OpenSearch, and
JSON and NDJSON files. It continues the panel's stored query only, so viewers can use it too; a
refresh or another time range starts again from the first page. The preview of the panel editor
offers it as well, for the stored query and for a changed one alike.

### Data links from fields, nodes and edges

The document explorer, the document card and the path panel take **Data links**: a link on a
**Field path** (`customer.id`) or, in the path panel, on a **Property of the node or edge**
(`customerId`; `id` falls back to the element's own id). The network and hierarchy panels have
[Actions](#actions-on-nodes) instead; data links they stored before show as actions. A link has a **Title**, an **Address**
and **Open in a new tab**. The address starts with `https://`, `http://` or `/` for a page of
Kalzit; `${__value}` is the field's value and `${__field}` its name, dashboard variables such as
`${region}` work too, and every value is URL-encoded. To open another dashboard with the value as
its variable, write `/dashboards/<id>?var-customer=${__value}`: a dashboard takes `var-name`
parameters as the starting values of its variables (a fixed-values variable only one of its
values, a single-value variable the first of several; a constant keeps its own) and then takes
them out of the address. The host of a web address is written out: placeholders and variables
go in the path, query or fragment, never in the host. The panel editor keeps **Apply** until
every data link has a field, a title and an allowed address.

Where links show: the document explorer offers a field's links while its value is selected (with
a whole document selected, the links of all its fields), the document card under its title,
and the path panel with each node and edge of a path. A link shows only where the field has a
plain value. The server refuses other addresses (`javascript:`, `data:`, `mailto:` or another
site without a scheme) when the dashboard is saved, at most 20 links per panel, and links always
open with `rel="noopener noreferrer"`.

![Documents as a tree, schema and distribution](../screenshots/dashboard-documents-dark.png)

## Graph panels

For `graph` results (see [Explore](explore.md#graphs)): **Network** (nodes and edges in a free
layout, WebGL; groups and an explorer), **Hierarchy** (directed structures in layers) and **Paths**
(paths as sequences of nodes and edges, for example from `shortestPath`).

![Network, hierarchy, path and explorer panels on a Neo4j shop graph](../screenshots/graph-panels-dark.png)

The options are grouped as in the panel editor:

- **Nodes**: **Node name property**; **Color by** Label (with **Color and shape per label**: a
  palette color and a shape for each label), Property (a number along a **Color scheme**: blue,
  green-yellow-red or gray ramp, with an automatic or fixed **Range**; or **By value (text)**, a
  palette color per value; nodes without the property are gray), Community or Component
  (communities are computed in the browser up to 2,000 nodes; above that a Neo4j source with GDS
  or a Memgraph source with MAGE computes them, when you may query the source, see
  [Graph algorithms](data-sources.md#graph-algorithms-neo4j-gds-memgraph-mage)); **Node
  size** by edges, a property or all the same, with the smallest and largest size in px. Each label
  also gives its nodes a shape, circle, square or diamond, in the order of the labels unless the
  panel sets one (**Shape per label**, whatever colors the nodes), so labels stay apart without
  colors too, as with Windows high contrast; the legend shows the shapes.
- **Edges**: **Edge width property**, **Arrows for the direction** and **Edge type labels**, each
  always, at the selection or never.
- **Labels on the drawing**: by zoom level (with **Always label the largest** N), always, or only
  the selection.
- **Click on a node**: the **Action** (details, set the variable, load neighbours), the dashboard
  variable a click sets with the node property it takes, and **Open the details too**.
- **Layout** (hierarchy only): **Kalzit layers (default)** or **ELK layered**, see below.
- **Explorer**, **Large results** (network; see [Large results](#large-results)), **Limits and
  groups** (hierarchy and paths: **Node limit**) and **Time**
  (an edge property with a timestamp adds a time slider; separate from the time bar, see
  [Time in the graph](graph-time.md)).
- **Actions**: a dashboard, a page of Kalzit or an address opened with values of a node, see
  [Actions on nodes](#actions-on-nodes).

The panel's tools also hold the **Filter** bar (Shift+F; see [Filtering a graph](graph-filters.md)),
the **Time** bar (T; see [Time in the graph](graph-time.md)) and quick answers such as
**Find path** and **Most important nodes** (see
[Graph algorithms and paths](graph-algorithms.md#quick-actions-on-the-canvas)).

### Actions on nodes

An action opens something for a node: **A dashboard** (its variables filled from the node), **A
page of Kalzit** (a path such as `/explore?q=${name}`) or **An address outside Kalzit**
(`https://`, `http://` or `mailto:`). Each action has a **Title**, **For nodes with label** (or
**Every node**) and **Parameters**: a name and where its value comes from, a **Property of the
node**, the **Name of the node**, its **Label**, its **Id**, or a **Dashboard variable**. A
dashboard action passes each parameter as the dashboard variable of that name; an address takes
it where `${name}` stands. **Pass the time range on** adds the dashboard's time range to a
dashboard or a page. Values are encoded for the address, and the scheme and host are written out
in the action, never taken from a value.

Nodes offer their actions in the context menu (group **Actions**) and in their details. A node
that lacks a parameter's property keeps the action, greyed, with the reason ("This node has no
customerId."). Addresses outside Kalzit are marked "leaves Kalzit" with their host and open in a
new tab without a way back to the page. Edges offer the actions for every node that read only
properties, where the edge has them. On public links only actions with **Also show in public
links** appear, and never ones into Kalzit; their properties become part of the public answer.
At most 20 actions per panel, 10 parameters per action.

Data links a graph panel stored before actions appear as actions (a parameter `__value` reads the
link's property) and keep working; the panel stores them as actions with its next save.

### Linked panels

A dashboard's panels can pass a selection on to each other (**Linked panels** in the panel
editor). **Give selection** passes on what you select in this panel: nodes in a graph, rows in a
table (click, Ctrl or Cmd for several, Shift for a block, or the check boxes), bars in a bar
chart. **Take selection** lets this panel follow another's: a table or chart keeps only its loaded
rows with a selected value, with **Selection** and "6 of 15 rows · filtered by the selection in
..." above it; a graph highlights the matching nodes (the rest turns pale) and keeps its own
selection, with **Select highlighted** and **Clear**.

Panels meet through shared keys such as `customer_id`. A graph panel names them per label (label,
property, key); a table or chart takes a key through a field of the same name or a field you map
to it, and the editor lists each key of the dashboard with the field that carries it and suggests
fields with a close name. Nothing connects without being shown there. The dashboard shows where
the selection comes from ("Selection from ...: 2 nodes") with a cross to clear it; Escape clears
it too, after any open menu or card. Everything runs in the browser on what the panels have
loaded, no query runs for it, and the selection is not kept in the address. Up to 1,000 values
per key are passed on.

### Style rules

**Style** (in the panel editor, and as a button in the panel head) is a list of rules on top of
the basis above (color by label, size by degree, shape per label), which still holds wherever no
rule sets a target. Each rule reads as a sentence: when, for which label or edge type, then what.

- **When**: **Always**; a **Condition** on a property (numbers: equals, less, greater, in a range,
  exists; text: equals, contains, starts with, exists, without case unless **Match case** is on;
  dates: on, before, after, between, in the last N days; booleans: is true, is false); or **Per
  unique value** of a property, with an honest count ("12 of 48 values"): the eight palette colors,
  then the same colors with another shape up to twelve values, the rest as "Other" in a neutral
  color. A value keeps its color when the result changes.
- **Then** for nodes: color, size, shape (circle, square, diamond, triangle, hexagon), icon, frame
  (solid or dashed, always neutral), label (text with `{property}`) and badge (at most six
  characters). For edges: color, width, line style (solid, dashed, dotted), label and arrow.
- **Colors** come from the data palette (eight), two neutral tones and good, warning, critical;
  never the accent color. With a status color the editor asks for a second cue (badge, shape or
  icon).
- **Order**: rules apply from top to bottom; when two set the same target, the lower one wins.
  Alt+Up and Alt+Down move a rule. A rule can be switched off, rests (and says why) while its
  property is not in the result, and names the rules below that override it.
- At most 50 rules per panel. **Take over rules from another panel** copies the rules of another
  panel of the dashboard; nothing is linked.

The legend under the drawing names each rule in words with its matches; a click selects them. The
**Style** button in the panel head opens the same list at the side: while viewing a dashboard a
change there applies to your view only, it is saved in edit mode. Tables made from a graph (node
or edge tables) take the same rules: the color as a dot before the value that decides it, icon and
badge at the label, a label rule replaces the text; there a rule wins over the column's color
scheme, thresholds and value mappings, and the panel says so. Icons come from a subset of about 360
[Lucide](https://lucide.dev) icons (ISC), listed in the third-party notices. With forced colors,
rule colors drop out; shape, frame, icon, badge and label stay.

Selecting a node opens its details beside the drawing (over it in narrow panels): labels, typed
properties, edges and component, and its neighbours grouped by edge type and direction, with **Load
neighbours** and **Set $variable**. The selection is shown quietly: the node's name in bold on a
neutral tint, everything else dimmed. Shift+click (or Space on the keyboard) adds nodes to the
selection; **Show only the selection** (S) hides the rest, and a multi-value variable takes the
values of all selected nodes (**Set $customers (2 values)**). **Pin** (P) keeps a node when you take
back explorer steps. Your pins and selection are kept for you on that dashboard panel, on the
server; they change neither the panel nor its query. The legend under the drawing hides and shows
labels, and the **Layout** button opens a menu to arrange this view (see below). The network spreads its
nodes over the panel, as far as the panel has room, so that nodes do not lie on each other and the
names that fit show beside their node; a name that would cover a node, another name or the panel's
edge shows once zooming in gives it room, and a short panel draws its nodes smaller. Labels shown
always (the **Always** mode) and the labels of selected nodes are drawn whatever they cover, so they
may lie over each other. A selection gives a multi-value variable at most 100 values and says so; a
click on a node whose neighbours cannot be loaded opens its details instead.

The canvas tools in the panel's toolbar row (after the divider, before Export; in a narrow panel
some of them sit under **More tools**) choose how the pointer selects (**Pointer** V, **Rectangle** R,
**Lasso** L; Shift adds to the selection, Alt takes out, a double click keeps the tool), open the
**Search** (F) and hold **Undo** and **Redo** with the history of this view, and zoom. Dragging a
node moves it and pins it where you drop it; **Release** (P) lets the layout place it again.
While viewing, your pinned nodes, their places and what you hid are kept for you; in the panel
editor, pinned nodes are saved with the panel for everyone. Resting the pointer on a node or an
edge (or I on the keyboard) shows its info card; the panel editor chooses up to four properties
per label for it. A click on an edge selects it and opens its own details. A right click (or
Shift+F10) opens the menu of a node, an edge, the selection or the empty canvas, with **Hide** (H),
**Show hidden** (Shift+H), **Invert selection** (Ctrl+I) and more. The search looks through
captions and properties of what the panel has loaded and jumps to each hit; the minimap (M) shows
where you are. Ctrl+Z takes back the last step of the view: moving, pinning, hiding, explorer
steps, opened groups; zoom and selection are not part of it. Every key is listed under **Graph**
in the keyboard help (?).

![A network panel with a customer selected and the details beside the drawing](../screenshots/graph-inspector-dark.png)

The **Explorer** (on in the toolbar, on from the start with the panel option) loads a node's
neighbours step by step: each step appears in the **Steps** line, a click on an earlier step takes
back all later ones (asking first from three on), a step still loading can be cancelled, and
**Undo** (Ctrl+Z) and **Start over** take steps back. **Neighbours per step** (at most 200, the best
connected first), **Edge types** and **Direction** apply to the next step; **Load N more** continues
with a node's next neighbours. **Open as a query in Explore** turns what is shown into a read-only
Cypher query in Explore's editor (Neo4j and Memgraph). Loading neighbours needs query access to
the data source. On TigerGraph Kalzit writes the GSQL for each step from the graph's schema; the
explorer follows a directed edge type against its direction only through its reverse edge type
and says which ones it cannot follow
([Data sources](data-sources.md#tigergraph-explorer-steps-and-algorithms-in-the-database)).

The **Layout** menu of a network offers forces, hierarchy and six more layouts, each with a short
sentence on what it does or why it cannot apply to this result: **Radial** (rings around the
selected nodes, or around the best connected node when nothing is selected), **Circular**, **Grid**,
**Coordinates** (two number properties or a `point` property), **Map** (nodes at their place on
the same map as the map panel, by a `point` or by **Latitude** and **Longitude**, found by names
such as `lat` and `lon` when none are chosen; dragging moves the map, not a node, and the style
rules apply as everywhere) and **Timeline** (nodes by a time property, one lane per label or one
for all). Circular and grid order the nodes by label, name or
number of edges. All layouts run in a web worker, show progress with **Cancel**, and are
deterministic. **Arrange again** (Shift+L) is offered where the result can come out differently:
forces start from another position, and radial arranges around the nodes selected now; the other
layouts are fixed by their input. Quiet lines behind the graph show the rings, axes and lanes, and
nodes a layout has no place for (no value, no time, no place) stand in a strip with their number
and the reason. The guide lines are a view aid: they are not part of an exported image. Times are read as
Unix time or from date text: a date alone (2021-03-14) counts as midnight UTC, a date with a time
but no zone as time in your browser's zone. A result too large for the hierarchy offers
**Close groups**. Pinned nodes stay in place, and changing the layout releases them. In the panel
editor the choice is stored with the panel.

![Explorer mode: a customer's orders loaded as a step in the Steps line](../screenshots/graph-explorer-dark.png)

A **Hierarchy** lays out at most 10,000 drawn nodes (closed groups count as one node); a larger
result offers **Show as a network**. Edges that close a cycle are noted. By default it uses
Kalzit's own layered layout. Under **Layout** you can pick **ELK layered** (the Eclipse Layout
Kernel) instead, with its **Direction** (top to bottom, left to right, bottom to top, right to
left), **Node spacing** and **Layer spacing** in px and the **Edge routing** (orthogonal or
polyline; edges are still drawn straight, the routing sets how much room ELK keeps for them). ELK
loads only when a panel uses it, so the first drawing takes a moment longer and says "Loading ELK
and arranging the graph"; the same result always gets the same layout. If ELK cannot run, the panel
shows Kalzit's layout and says so. ELK runs in a web worker; a browser without workers shows
Kalzit's layout. **Paths** shows the first path
open and the others folded with their chain of nodes; each edge shows its type, direction and
properties, each node its labels and first two properties; at most 50 paths, with a note when there
are more, and **Show as table**. Browsers without WebGL 2 show every graph as a table; **Show as
table** is also available on demand. Keyboard: Tab into the drawing, arrow keys move to the nearest
node, Enter loads neighbours or opens a group, Escape clears the selection.

| | |
|---|---|
| ![A category tree as a hierarchy in layers](../screenshots/graph-hierarchy-dark.png) | ![A shortest path from a customer to a product](../screenshots/graph-path-dark.png) |
| Hierarchy | Paths |

### Large results

A network whose result has more nodes than its **Node limit** (5,000 unless set, at most 20,000)
is kept on the server as a whole and drawn as groups: a group stands for its nodes with their
count, and edges between groups are drawn as one line each. Opening a group draws its nodes or
its next level; **Divide…** splits a group by a property; a node can be shown next to its group
and put **Back into the group**. Grouping is a view: the result stays as it is.

**Large results** in the panel editor sets how a network panel does this:

- **Group**: **Automatic** groups only when the result is over the node limit; **Always** groups
  every result; **Off** shows the result as it is up to the node limit and, above it, asks
  whether to divide it into groups or to show the best connected nodes.
- **Levels**: up to three levels, from outside in. The first groups all nodes, by label or by a
  property; the next ones by a property, of all nodes or of one label's nodes. A property name
  over 100 characters cannot form a level; the field says so and keeps the levels as they were.
- **Open on load**: label groups that are open for everyone who opens the panel (at most 20).
- **Node limit**: how many nodes the panel draws at most.
- **Bundle edges**: edges between two groups as one line, wider with more edges. Off, closed
  groups have no lines between them.

What someone opens stays theirs: the levels, the open and divided groups and the nodes shown
next to their group are kept for that person on that dashboard panel, in a link copied with
**Share** (inside the organization), and in a saved [exploration](graph-explorations.md). When
the result has changed, the panel says how many of the kept groups or nodes are no longer in it.

**Table** in the panel's toolbar shows a large result as tables, worked out on the server and
read a page at a time: **Groups** (a tree with the nodes of each group, their share, **Edges
inside** and **Edges leaving**; an edge between two groups counts at both), **Nodes**,
**Edges** and **Bundles**. The nodes and edges can be searched and sorted. **Show nodes** on a group and
**Show edges** on a bundle open the other tables narrowed to them, **Show all** widens them
again. The tables do not change what the drawing shows.

Panels of one dashboard with the same query, options and time range share one read and one kept
result; a panel that asks while the read runs follows its progress. A [report](reports.md) draws
a large network as the panel's saved groups, with a line such as "4 groups for 100,000 nodes".
On a [public link](sharing.md) a network shows at most its node limit.

Graph steps (counts per label, degree, top N, shared neighbours, a table from the graph) work on
a graph panel's result as in Explore; see [Graph steps](explore.md#graph-steps).

## When a panel shows an error

A panel whose query fails stays calm: a small warning sign appears in its header, next to the
title. Point at it or click it to see what went wrong: a plain sentence first, the data source's
own text under **Technical details** (with **Copy details**), and **Try again**, **Inspect** and a
link back to this section.

- **The last result stays.** When a refresh fails, the panel keeps showing its last result and its
  header says since when, for example "As of 09:41". Nothing on screen is newer than that time.
- **One of several queries failed.** The panel draws what the others answered; the header says
  which one is missing, for example "Query B missing".
- **No result yet.** The body says "The query failed" with one sentence why, **Try again** and
  **Inspect**.

What the sentences mean and what usually helps:

| The panel says | What usually helps |
|---|---|
| Kalzit could not read the query | Check how the query is written, for example a comma or bracket too many. The technical details name the place. |
| Kalzit only runs queries that read | Remove statements that change data, and send one statement at a time; see [Read-only](data-sources.md#read-only). |
| The data source did not answer | Check that the database is running and reachable from the Kalzit server; see [Testing a connection](data-sources.md#testing-a-connection). |
| The query took too long | Choose a shorter time range or narrow the query. |
| The data source did not accept the stored sign-in | Check the user and password or token of the data source. |
| You may not run this query | Ask an administrator for access to the data source. |
| The data source no longer exists, or you may not use it | Pick another data source in the panel editor. |
| The result is larger than the server allows | Narrow the query or the time range. |

People who may not read a data source see that the query failed, without the source's own text.
Where the sentence would point at the technical details, the panel says "The query failed. A
server admin can find the cause in the server log with the request ID."; a timeout, a busy server
and the other cases above keep their own sentence. Either way the technical details hold only the
request ID. Public links and snapshots never show error texts.
