## Improved

- Graph panels have a time bar (button "Zeit" or T): a histogram over a date of the nodes or
  edges, or over a lifetime with a start and an end. Pick a range by dragging, typing or with the
  keys, look at the graph on one date, or compare two dates: new, removed and changed elements
  get "+", "−" and "≠" marks and a column in the table. Playback moves the range through time
  while the layout stays and says which step it shows. The range is a time filter of the filter
  bar as well, the bar may follow the dashboard's time range, and everything works offline
  ([Time in the graph](../../guide/graph-time.md)).
- "Als Zeit lesen…" reads times that stand in the data as text or numbers, with a format such as
  DD.MM.YYYY, MM/DD/YYYY HH:mm or seconds since 1970, and shows a sample before it is taken.
- The first time the time bar opens, a tip shows how to pick and play a range; it follows
  "Tipps zeigen" in your account.
- Dates in graph filters are read and shown in your account's time zone instead of UTC.
- Verwaltung > Einstellungen > Graph sets how many bars the time bar draws (400) and the
  shortest playback step (250 ms); an organization may only make them stricter.

## Checklist for Windows (manual)

- Open a dashboard with a network panel whose edges or nodes carry a date, press T on the
  drawing: the time bar opens with a histogram. Drag a range, press Space to play, press Space
  again: the range stays where it stopped and Ctrl+Z takes it back.
- Switch to "Unterschied": "+", "−" and "≠" marks appear on the drawing; reload: the bar is back
  as you left it.
- On a panel whose dates stand as text such as "15.01.2026": open the bar, choose "Als Zeit
  lesen…", check the sample, take it: the histogram shows the dates.
