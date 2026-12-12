# Time in the graph

The time bar of a network or hierarchy panel shows when the nodes and edges of the result came
about, lets you pick a range of time and play it, knows lifetimes with a start and an end, and
shows the difference between two dates. The layout stays where it is: nothing moves, only what is
in time is drawn strong and the rest pale (or hidden). Everything runs on the result the panel has
loaded, in your browser; nothing is asked of the database, and it works offline.

## Opening the bar

**Time** in the panel's tools, or **T** with the focus on the drawing, opens the bar under the
drawing and puts the focus on its histogram. A bar that was set up for the panel opens by itself.
On a very small panel the bar is not offered. The first time it opens, a tip says how to start:
drag across the histogram, Space plays. **Got it** closes the tip, **No more tips** turns all tips
off (as **Show tips** in your account does).

## Where the time comes from

**Time from** names the property the bar reads, for example "PLACED · at". The bar picks one from
the result: a date on edges first, then a lifetime, then a date on nodes. The menu lists every
property of the result that holds a date or a point in time, grouped by edges, nodes and
lifetimes:

- A **point in time** on an edge or a node says when it came about. The histogram counts how many
  come about per step.
- A **lifetime** is two properties, a start and an end, such as "valid_from" to "valid_to". The
  menu suggests pairs whose names belong together; **Own lifetime…** takes any two. The histogram
  counts how many live per step. A missing start means "from the beginning", a missing end "still
  alive". An end before the start is a fault in the data: such an element counts as "time
  unclear" and stays visible.
- An edge lives as long as both its ends live.

Times are read and shown in your account's time zone. A date without a time ("2026-03-01") is
that day where you are.

### Time as text or a number

When the time stands in the data as text other than "2026-03-01" or as a number, **Read as
time…** in the menu (and in the bar's message when nothing has a time) reads it with a format:

- **Seconds since 1970 (Unix)** and **Milliseconds since 1970** for counts, also when they stand
  as text.
- A pattern such as **DD.MM.YYYY**, **MM/DD/YYYY HH:mm** or **YYYYMMDD**, or one of your own made
  of YYYY, MM, DD, HH, mm and ss with the characters `. / - : , T` and spaces.

A sample shows how the first value reads and how many values the format reads, before you take
it. Text without a time zone is read in your account's time zone, and a day that does not exist
(31 February) is no time. The source then shows as "BOUGHT · day, read as DD.MM.YYYY", and its
range in the filter bar reads the values the same way.

The menu also sets the **step**: automatic (12 to 60 bars), day, week, month, quarter or year.

## Range, date and difference

- **Range** shows what lies in a range of time. Drag over the histogram to draw a range, drag a
  handle to move one end, drag the area between them to move the whole range, and double-click a
  bar to pick just it. The range snaps to whole steps. A click on the range below the histogram
  opens the exact input with any day and quick ranges (all, last 30 days, last 90 days, this
  year).
- **Date** shows the graph on one day: for points everything up to that day, for lifetimes
  everything alive on it.
- **Difference** compares two dates, A and B. New elements get a "+", removed ones a "−" with a
  dashed outline, changed ones a "≠"; new and changed edges carry their sign at their middle.
  The list next to the bar counts them, and the table view
  adds a column "A → B". **Only changes** leaves out what is the same at both dates. The
  difference takes every time set up for the view, each for its own label or edge type; a time
  marked **time of change** only says that something changed. In an exploration,
  **Snapshot as A…** compares a kept snapshot (A) with the graph now (B).

The range is a filter: it shows as a time filter in the filter bar too ("one filter, two views"),
and dim or hide of the filter bar applies to it.

## Playing

**Play** moves the range through time, one step per second at 1×. The playback menu sets the
kind (**Window moves** keeps the width of the range, **Grows** keeps its start), the speed
(0.5×, 1×, 2×, 4×) and what happens at the end (**Stop** or **Start over**). While it plays, the
bar says where it stands: "playing · step 3 of 12". A click, a drag, a zoom or a key on the
drawing, loading neighbours with the explorer, or closing the bar stops the playback. Where it
stopped is one step of the view's history, so **Undo** (Ctrl+Z) takes it back.

## Following the dashboard

**Follow the dashboard's time range** in the exact input makes the range the time range at the
top of the dashboard (or of Explore). The handles are fixed then.

## Where the bar is kept

- **Panel editor:** the bar's settings and range are the panel's own, saved with the dashboard for
  everyone.
- **Viewing a dashboard:** a change is yours alone, kept for you with the panel like your filters.
  **Back to the panel's state** in the canvas menu returns to the panel's.
- **Explore:** the bar belongs to the analysis on screen and is saved with it.

Public links and snapshots keep only the properties the time bar reads.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| T | Open and close the time bar (on the drawing) |
| Left, Right | Move the range by one bar |
| Shift+Left, Shift+Right | Move the end of the range |
| Alt+Left, Alt+Right | Move the start of the range |
| Space | Play and pause |
| Home, End | Range to the start, to the end |
| + and - | Zoom the time axis in and out |
| Escape | Clear the range: everything |

T on its own opens or closes the bar once no second key follows; T followed by an arrow, Z or
C still changes the time range of the dashboard and leaves the bar as it is. Each handle is a slider that
names its day. Changes are announced once they are made, for example "Time range 1 Mar 2026 – 31
May 2026. 5 of 15 edges in the range."; a playback says where it stands at most every two seconds.
**Show as table** lists the bars with their counts.

## Limits

The histogram draws at most 400 bars and a playback step lasts at least 250 milliseconds. The
server admin can change both in **Administration > Server > Graph**; an organization can only make them
stricter in **Administration > Organization > Graph**.
