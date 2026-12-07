# Panels: text cut in short panels

Owner reports for 0.8.6 (whole-UI fix and polish): text in dashboard panels cut off at its top or
bottom in short panels. Copied from the 0.8.5 UI audit (`panel-wave1.md`, section "Wave 4 (owner
reports)"), ids kept; file references are on `origin/main` at `a2cbf3a2b` unless a line says
otherwise.

| Id | Severity | Status |
|---|---|---|
| PANEL-44 | major | fixed (`988343940`, #535) |
| PANEL-45 | minor | fixed (`988343940`, #535) |
| PANEL-46 | minor | fixed (`988343940`, #535) |
| PANEL-47 | minor | not fixed (moves to the map follow-up) |

## PANEL-44 Bar gauge: rows that do not fit are cut through the name and cannot be scrolled to

- **Where:** bar gauge panel, horizontal, names left or on top, any panel whose list is lower
  than its rows (2 to 5 grid rows high with 1 to 16 rows); all widths; both themes; all
  languages. `ui/src/panels/viz.css:544-554` (`.bargauge__list`: `overflow-y: auto` together
  with `align-content: center`), the row floor in `ui/src/panels/bargauge/index.tsx:190`
  (`ROW_MIN = 20`) and `:212-222` (`gaugeRows`: the row never goes below 20 px, or 20 px plus
  the name line when the name is on top).
- **Problem:** reported by the owner: a horizontal bar gauge "Öffnungszeiten je Bundesland (% der
  Einrichtungen)" with one visible row "Thüringen 14,4 %" shows the name with its top cut off.
  A panel 2 grid rows high gives the list 18 px. Whenever the rows are higher than the list, the
  centred rows overflow by the same amount above and below; a scroll container cannot scroll
  above its start, so the upper half of the overflow is lost for good. With 16 rows in a 5-row
  panel the first 5 rows cannot be reached; with the name on top, one row in a 2-row panel loses
  the whole name line. The name's `.truncate` is not the clip.
- **Fix:**
  1. `.bargauge__list` centres with `align-content: safe center`: centred while the rows fit,
     from the top (and scrollable) once they overflow.
  2. `gaugeRows` shrinks a single row to the list instead of letting it stand out, and when not
     even one name line and the least bar fit above each other it places the name beside its
     bar (`placement`), so the name line is never the part that is cut. A list not measured yet
     keeps the chosen placement.
  3. Regression: unit tests of `gaugeRows` (`ui/src/panels/viz.test.tsx`) and the e2e check
     `ui/e2e/panel-clipping.spec.ts` (see "Regression checks").
- **Status:** fixed in `988343940` (#535).

## PANEL-45 Short stat panel: name and value cut at both edges at once

- **Where:** stat panel with less than about 65 px per value (a 2- or 3-row panel, or several
  values in one column); all widths; both themes; all languages.
  `ui/src/panels/panels.css:494-510` (`.stat` rows `minmax(0, 1fr)`; `.stat__item`
  `overflow: hidden`), `ui/src/panels/viz.css:420-424` (`.stat__item` `align-content: center`),
  `ui/src/panels/stat/index.tsx:104-142` (`statLayout`: drops the trend line below 112 px, writes
  the value smaller below 72 px, nothing below that).
- **Problem:** once name, gap and value need more height than the cell, the centred content
  overflows both ways and the item's `overflow: hidden` cuts the top of the name and the bottom
  of the value. In a 2-row panel (18 px body) even the small value with its padding does not fit.
- **Fix:** `.stat__item` centres with `align-content: safe center`, and `statLayout` has two more
  steps, with heights derived from the type and space tokens: below the height of name plus
  value (4.125 rem) the name gives way (it stays for screen readers and in the value's tooltip);
  below the small value with its padding (2.5625 rem) the value stands without padding at the
  body type size (`stat--tiny`). Unit tests in `ui/src/panels/chartFit.test.ts`.
- **Status:** fixed in `988343940` (#535).

## PANEL-46 Graph panel state in a short panel: its top is lost

- **Where:** graph panels showing a state instead of the drawing (empty result, hierarchy too
  large) in a short panel; all widths; both themes. `ui/src/panels/graph/graph.css:452-464`
  (`.graph__state` `align-content: center`) and `:488-491` (`.panel-card .graph__state`
  `min-height: 0; overflow: auto`).
- **Problem:** icon, sentence and actions are centred in a scroll container; when they are
  higher than the panel the icon and the first line are cut and cannot be scrolled to.
- **Fix:** `.graph__state` centres with `align-content: safe center`.
- **Status:** fixed in `988343940` (#535).

## Same pattern elsewhere (sweep)

The e2e check below ran over every built-in panel type at 2 and 3 grid rows before the fix
(8 of 8 width and theme runs failed, 23 panel cases at 2 rows and 12 at 3 rows) and after it.
Besides the three findings it found the same pattern, centred or fixed-height content with no
way to scroll, in these places, fixed in the same change:

- **Bar gauge, vertical:** at 1024 and 1440 px four columns of a 6-column panel are narrower than
  a value at the large type step; the centred value was cut at its left edge. The columns centre
  with `justify-items: safe center`, and when the widest value does not fit a column
  (`narrowColumns` in `ui/src/panels/bargauge/index.tsx`, unit tests in
  `ui/src/panels/viz.test.tsx`) the values take the small step, with an ellipsis where even that
  does not fit; the tooltip names them whole. In a 2-row panel value, bar and name of a column
  do not fit above each other at all: columns that overflow their list draw as rows up to that
  height (`drawnOrientation`), which the row rules above keep whole, and go back to columns once
  the panel is higher.
- **Empty and "does not fit" lines** (`.panel-empty`: documents, schema, distribution, document,
  network, hierarchy, path and trace panels given a table; `.fit-hint`: trend and XY panels
  without fitting fields): the line kept the panel padding and stood out of a 2-row panel at its
  bottom, the hint's button out of a 3-row one. In a panel body they drop the vertical padding
  (the body has its own), centre with `safe center` and scroll when still longer
  (`ui/src/panels/panels.css`, `ui/src/panels/xy/xy.css`).

Checked and fine: timeseries, bar, table, piechart, histogram, heatmap, state timeline, status
history, gauge and text panels (the text panel scrolls), and the trace list rows
(`.trace-search`, `.trace-row__name`: single lines centred across their row only).

## PANEL-47 Map panel: its status line stands out of a 2-row panel

- **Where:** map panel 2 grid rows high, at 1024 and 1440 px (6 of 24 columns), both themes.
  `ui/src/panels/map/map.css:13-25` (`.map-panel__head`, `.map-panel__status`): the head with
  "2 von 2 Zeilen auf der Karte, ohne Kartenbilder" and the switch keeps its height above the
  map.
- **Problem:** the head is higher than the 18 px body, so the panel card cuts the status line
  6.5 px at its bottom.
- **Fix (proposed):** in a body lower than the head plus the least map, the status line gives
  way (or truncates to one line with its full text in a tooltip), as the stat name does.
- **Status:** not fixed: the map panel's files belong to the map performance work
  (`perf/map-canvas`) while it is open; the map case joins `ui/e2e/panel-clipping.spec.ts` with
  the fix.

## Regression checks

- `ui/e2e/support/clipping.ts`: two layout rules, measured in the page and judged by plain
  functions (unit tests in `ui/e2e/support/clipping.test.ts`):
  - `text-clipped-by-ancestor`: a line of text that an ancestor with `overflow` other than
    `visible` cuts through by more than 1 px vertically, or sideways without an ellipsis; text
    beyond a scroll container's edge that can be scrolled to is fine.
  - `scroll-origin-lost`: a scroll container whose content starts before its start edge with
    the scroll position at the start.
- `ui/e2e/panel-clipping.spec.ts`: every built-in panel type but the map (30 cases, the bar
  gauge in seven variants) 2 and 3 grid rows high, with the German state names, at 360, 1024, 1440 and 3440 px,
  light and dark; fails with the panel, the element and the cut.
- The rules are written self-contained because the layout rules of PR #521
  (`test/ui-layout-sentinels`) are not merged yet; they use the same format (rule name, element,
  detail) and move into its `RULES` list once it lands.
