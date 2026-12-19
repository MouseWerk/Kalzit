# Phone layout audit, December 2026

Owner request of 18 Dec 2026: on phones the UI still looks cut off, overflows or looks odd. This
audit measures every page of the UI sweep (`ui/e2e/sweep/pages.ts`, 133 pages, plus the handbook
and a graph dashboard) and the menus, pickers and dialogs they open, on `main` of 18 Dec 2026
(after #707). The patterns proposed to fix them are in [decisions.md](decisions.md).

## How it was measured

- A debug build of the server with the e2e fixtures and the route seed (`first-run.setup.ts`,
  `seedExtras`), and a graph dashboard from the test plugin (`graphDashboard()`).
- Playwright in Chromium with phone emulation (`isMobile`, `hasTouch`), German, light theme:
  360 x 780 and 390 x 844 (phones), 768 x 1024 (tablet portrait), and 360 x 780 in English as a
  control. At 360 px each page also had up to four of its menus, pickers and dialogs opened
  (261 opened states), plus the navigation drawer, the search and the command palette.
- Per page and state: horizontal overflow of the document and of `.shell__main`, elements past the
  viewport edge that no ancestor clips, boxes that scroll sideways, text cut without an ellipsis,
  tap targets (every visible control, inline links in running text exempt), form fields under
  16 px text, text under 12 px, tables, dialogs and popups outside the viewport, and fixed or
  sticky bars.
- The measuring script was a scratch file and is not committed; the gate proposal at the end turns
  its useful parts into rules.
- Pictures: `shots/` (14 compressed PNGs, named after the finding). Widths 360 and 390 look the
  same unless a finding names one.

## Summary

| Severity | Count |
| --- | --- |
| high | 6 |
| medium | 15 |
| low | 9 |

What already works and must stay:

- No page-level horizontal overflow: 0 of 135 pages at 360, 390 and 768 px, and 0 of 261 opened
  states, scroll sideways or have an element past the viewport edge. The existing overflow checks
  (`support/overflow.ts`, `layout-rules.spec.ts`) hold this.
- The navigation drawer follows board `MobileNav.dc.html` (304 px at 360, scrim, close in the
  head); the command palette fits the screen.

So "cut off" on a phone is not the page sliding sideways. It is controls that end mid-word at the
screen edge inside rows that scroll on their own (tabs, tables), content pushed below the fold by
stacked side panels and toolbars, desktop-sized controls, and form fields that make iOS zoom in.

The 360 px entries of the existing known lists are mostly not phone-specific: of the 258 entries at
360 px in `ui/e2e/glitch-rules.known.json`, 125 are `edge-misaligned`, 76 `ring-partial`, 54
`scroll-in-scroll` and 3 `double-frame`, and the same rows repeat at the wider widths. The phone
ones among them are named below (GS-33, GS-35, GS-38, GS-41, GS-47). `frames.known.json` has 3
entries, all at 360 px (alert timeline axis, data source table checkbox).

## Findings

Grouped by the shared pattern behind them. Each group names the decision that would fix it.

### A. Tabs and segment rows that scroll sideways and cut their last label (decision D1)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-1 | Alerting: rules, history, silences, contact points, policies | 360, 390 | The area tabs (Regeln, Richtlinien, Kontaktpunkte, Stummschaltungen, Verlauf) are 582 px wide in a 328 px row. The row scrolls sideways with no cue; "Stummschaltungen" shows as a lone "S" at the screen edge and "Verlauf" is out of sight, so two of five areas look missing. | high | D1: the kit's Tabs turn into a select ("Bereich: Regeln") when they do not fit. | `shots/M-alert-tabs-390.png` | `tabs-cut` `div.page > nav.alert-tabs.tabs` in `ui/e2e/phone-rules.known.json` |
| M-2 | Share dialog (dashboard, editing, graph dashboard) | 360 | The tabs "Link in der Organisation / Öffentlicher Link / Snapshot" are 435 px in 286 px; the second ends as "Öffentlicher Li", the third is out of sight. Public links and snapshots look absent. Same as GS-35 (scroll inside the dialog body). | high | D1 in the dialog, plus D3 (full-screen sheet gives the row 328 px). | `shots/M-share-dialog-360.png` | `tabs-cut` `div.share > div.tabs.share__tabs` in `ui/e2e/phone-rules.known.json` |
| M-3 | Plugins, plugin catalog, plugin trust (461 px in 328), plugin page (546 in 328), sign-in settings SSO tabs (489 in 328), trace span detail (389 in 276, GS-47), data source details drawer tabs (318 in 294) | 360, 390 | Same pattern: the last tab is cut mid-word ("Signatur und Ve", "Verweise" half shown). | medium | D1. | `shots/M-plugins-tabs-360.png` | `tabs-cut`, 5 entries in `ui/e2e/phone-rules.known.json` (plugins, plugin page, sign-in settings, data source drawer, span detail) |

### B. Wide tables (decision D2)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-4 | Plugins and plugin trust (807 px in 326), instances / updates (647 in 326), provisioning (511 in 326), usage (496 in 326), organization plugins (401 in 326), organization AI (335 in 326) | 360, 390 | These tables keep their desktop columns inside a sideways scroller; at 360 px only the first one or two columns show and nothing tells that more follow. Dashboards, data sources, alerting, members and reports already stack their rows (`stackTable.ts`), so phones see two table styles. | medium | D2: stacked rows by default in the kit's Table below the phone breakpoint. | none | `table-sideways`, 5 entries in `ui/e2e/phone-rules.known.json` |
| M-5 | Data sources with the details drawer open | 360 | Opening "Details zu ..." switches the list table back to an 864 px wide table in a 328 px frame behind the drawer. | medium | D2 (stacked rows regardless of the drawer), D5 (the drawer is a full-screen sheet on phones). | none | `table-sideways` `div.ds-table-frame > table.data-table.data-table--stack` in `ui/e2e/phone-rules.known.json` |
| M-6 | Handbook pages with tables (`section.hb-table`), help "Installation" code blocks (`pre`, up to 555 px in 328) | 360, 390 | Two-column reference tables squeeze the second column to about 180 px, so one row runs 12 lines; code blocks scroll sideways (acceptable for code). | low | D2 for the reference tables (stack term over text); keep `pre` scrolling. | none | `table-sideways` `li > table` (help: installation) in `ui/e2e/phone-rules.known.json`; handbook pages are not in the sweep |

### C. Content pushed below the fold by stacked side panels, cards and filters (decision D5)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-7 | Dashboards list | 360, 390 | The folder side panel (Alle Dashboards, Favoriten, Zuletzt geöffnet, Ordner, Playlists, Bibliothekspanels, Papierkorb) is stacked above the list, then search, tag, sort and view switch each take a row. The first dashboard starts at about 850 px, below the first screen. | high | D5: one row with a folder select and a "Filter" button; the list first. | `shots/M-dashboards-list-390.png` | none (layout order; no rule measures it) |
| M-8 | Data sources list | 360, 390 | Four status cards (2 x 2, about 210 px), search, status, sort, "Alle testen" and the shape filter each in a row: the first source starts at about 690 px. | medium | D5: status cards as one compact line of counts that filters; filters in the sheet. | `shots/M-data-sources-390.png` | none (layout order) |
| M-9 | Alerting rule list | 360, 390 | Text, two actions, tabs, seven state chips over three lines, search and shape filter: the first rule starts at about 480 px. | medium | D5 (state chips as a select or a scrolling chip row with a cue) and D1. | `shots/M-alert-tabs-390.png` | none (layout order); the tabs under M-1 |
| M-10 | Every settings page (Verwaltung, Konto) | 360, 390 | The settings frame puts the Organisation/Server switch, the settings search and the section select (each a row) above every page heading: about 130 px before the page starts. | low | D5: switch and section in one select; the search in the top bar's search. | `shots/M-members-390.png` | none (layout order) |
| M-11 | Ask | 360, 390 | "Kontext und Steuerung" (model, endpoint, allowed sources) is stacked under the composer and pushes the chat history down. | low | D5: the side panel opens as a sheet from a button in the header. | none | none (layout order) |

### D. Dashboard toolbar and title (decision D7)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-12 | Dashboard view | 360, 390 | The toolbar takes three rows (time range with arrows and zoom; refresh and share as split buttons plus "..."; the variable select), about 150 px before the first panel. Board MobileNav decision 6 (one "Filter" button with the count, variables as a sheet from below) is not built: each variable is a 150 x 30 px select whose list opens as a small desktop listbox with 30 px rows. | high | D7 and D4. | `shots/M-dashboard-360.png`, `shots/M-variable-list-360.png` | none (toolbar rows); the variable list under M-19 |
| M-13 | Dashboard editing | 360, 390 | A fourth row for "Dashboard speichern" (about 200 px of toolbar); the "Bearbeiten" badge and the star in the top bar cut the dashboard title to "Übersicht ...". | medium | D7: Save in a bar at the bottom (SaveBar variant, as Redesign089 frame 18 for alert rules); the badge leaves the top bar. | `shots/M-dashboard-editing-390.png` | none (toolbar rows) |
| M-14 | Top bar on deep pages (dashboard, data source, alert rule) | 360 | Long names are cut to one line in the top bar with an ellipsis and also not shown in full anywhere above the fold on the dashboard; the parent link above the title is a 15 px tall target. | low | MobileNav decision 8 is kept; the full title shows once as the page's h1 on phones (wraps), the top bar keeps the short one. | `shots/M-dashboard-360.png` | none; the parent link under M-19 in `ui/e2e/phone-rules.known.json` |

### E. Dialogs, pickers and popups (decisions D3, D4)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-15 | Every dialog (share, add step, add member, silence, confirmations) | 360, 390 | Dialogs stay floating boxes with 16 px margins: 328 x 748 px at 360 x 780, so they are full height anyway but lose 32 px of width to the margins, and the footer sits at the end of a scrolling body instead of staying in reach. Redesign089 frame 14 already says a dialog fills the screen on a phone. | medium | D3: full-screen sheet below the phone breakpoint, footer fixed at the bottom with the safe area. | `shots/M-share-dialog-360.png` | none (dialog margins) |
| M-16 | Explore: Schritt hinzufügen | 360 | The step catalog (1308 px) scrolls inside the dialog body, which scrolls too (GS-33, GS-38); the footer says "Eingabe fügt hinzu", a keyboard hint on a touch screen. | medium | D3 (one scroller: the sheet body), D10. | `shots/M-add-step-360.png` | `scroll-in-scroll` (GS-33, GS-38) in `ui/e2e/glitch-rules.known.json` |
| M-17 | Settings search results | 360 | The results popup is 684 px tall from y = 147 and ends at 831 px on a 780 px screen; it has no scroll of its own, so the last results are cut off at the bottom. | medium | D4: results as a sheet (or the popup capped to the viewport with its own scroll). | `shots/M-settings-search-360.png` | `outside-frame` `div.settings-search__popup > div.settings-search__results` at 360 (state "settings search") in `ui/e2e/glitch-rules.known.json`; `popup-outside-viewport` now also judges unmarked result lists |
| M-18 | Time picker (dashboard, Explore, playlist) | 360 | A 711 px tall popover with an inner scrolling preset list inside a scrolling popover (GS-32, GS-41); the "Von"/"Bis" fields at the bottom need a second scroll. | low | D4: bottom sheet with presets and the fixed range as two tabs. | none | `scroll-in-scroll` (GS-32, GS-41) in `ui/e2e/glitch-rules.known.json` |

### F. Tap targets and form fields (decision D6)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-19 | Whole UI | 360, 390, 768 | Controls keep their desktop size on touch: buttons, selects, text fields and segmented controls are 32 px tall, tabs 29 px. At 360 px 2107 of 2579 measured targets (82 %) are under 44 px and 302 under 24 px. Boards Redesign089 frame 9 and Start089 frame 13 ask for 44 px targets on phones. | high | D6: control height token 44 px under `pointer: coarse`, in the kit only. | `shots/M-dashboards-list-390.png` | `tap-target`, 90 entries (under 44 px, not under 24 px) in `ui/e2e/phone-rules.known.json` |
| M-20 | Smallest targets: dashboard star 24 x 24, panel alert badge 32 x 24, panel menu 34 x 26, settings switches 38 x 24, checkboxes 24 px, "Makros" disclosure 57 x 24, trace segment 40 x 24, "+2 weitere Teams" 34 x 26, breadcrumb parent links 15 px tall (91 pages) | 360, 390 | Under 24 px in at least one direction or close to it; misses are likely, the panel menu sits next to the alert badge. | medium | D6: 44 px hit area (padding or a `::before` target) while the icon stays small. | `shots/M-dashboard-360.png` | `tap-target-tiny`, 26 entries (under 24 px) in `ui/e2e/phone-rules.known.json` |
| M-21 | 95 of 135 pages, 369 fields (search fields, settings inputs, selects, query editor) | 360, 390 | Form fields use 14 px text. iOS Safari zooms the page in when a field under 16 px gets focus and does not zoom back out, so the page then looks cut off at the right edge until the person pinches out. This is the most likely source of "weirdly cut off" on an iPhone. | high | D6: 16 px text in form fields under `pointer: coarse` (not `maximum-scale`, which blocks zoom). | none | `field-zoom`, 20 entries in `ui/e2e/phone-rules.known.json` |
| M-22 | Role page (39 texts under 12 px), Explore (26), alert rule (22), panel editor and new panel (17), network settings (10), help installation (91, code) | 360 | 11 px labels, mono tags and counts are hard to read on a phone. | low | Smallest text token 12 px on phones; check `--font-size-xs` users. | none | none (no rule for text under 12 px) |

### G. Editors (panel editor, Explore)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-23 | Panel editor, new panel | 360, 390 | The lower pane (queries, steps) is 36 px wider than its box (362 in 326) and scrolls sideways; the "Zum Dashboard" label in the back button is clipped. The options pane is stacked far below the preview and the queries. | medium | Fix the pane's min-width (likely the step and query rows); D5 for the options pane (sheet from an "Optionen" button). | none | none |
| M-24 | Explore, Ask, add step, handbook search, query editor tips | 360, 390 | Keyboard hints on touch screens: "Strg+Eingabe führt die Abfrage aus, Strg+Leertaste ...", "Eingabe sendet, Umschalt+Eingabe neue Zeile", "/" in the handbook search, tips built on Kbd keys. Only two places (AddPopover, RangePopover) check `pointer: coarse`. | low | D10. | `shots/M-explore-result-390.png` | none |

### H. Graph canvas (decision D8)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-25 | Dashboard with a graph panel | 360, 390 | The panel's tools take three rows (Graph/Tabelle, Stil, Filter; Zeit, Explorer; select, undo, "...", Kräfte; download), about 170 px of the panel; the drawn graph is not fitted to the narrow canvas (a node sits at the left edge, its edge runs off the bottom). | medium | D8: one tool row with "..." and fit-to-view when the canvas is narrow. | `shots/M-graph-panel-360.png` | none |
| M-26 | Graph canvas, lasso and minimap | phones | The canvas takes every touch (Sigma's pointer handling, `touch-action: none` on `.graph__marquee` and `.graph-minimap__canvas`). A full-width graph panel can trap the page scroll, and there is no touch way to lasso or open the node menu (right click, long press). Not provable with Playwright's touch emulation; to check on a real phone. | medium | D8: resting canvas that one finger scrolls past; tap to interact. | `shots/M-graph-panel-360.png` | none (real phone only) |

### I. Breakpoints and the tablet width (decision D9)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-27 | Dashboard toolbar, shell, analyses, graph patterns, Explore | 768 exactly | The phone breakpoint is written 12 ways (`max-width: 48rem` 28 times, `width > 48rem`, `width < 48rem`, `width <= 48rem`, `min-width: 48rem`, `max-width: 47.99rem`, `not (max-width: 48rem)`, container queries). At exactly 768 px (iPad portrait) `min-width: 48rem` and `max-width: 48rem` both match: the dashboard toolbar is sticky (desktop rule, `toolbar.css` line 40) and arranged for phones (line 118) at once; analyses and graph patterns (`width < 48rem`) are wide while the shell and panel grid (`width > 48rem` false, `max-width: 48rem` true) are in phone mode. JS repeats it three ways (`WIDE_QUERY`, `PHONE_QUERY`, `SINGLE_COLUMN`). | medium | D9: one breakpoint, one spelling, one JS module, a kit test that refuses other spellings. | `shots/M-dashboard-768.png` | `ui/src/styles/breakpointBaseline.json` (`breakpoints.test.ts`): 7 spellings in 36 file entries, 53 places |
| M-28 | Whole UI | 768 | At 768 px the shell is a drawer and dashboards are one column with the stacked phone toolbar, while Explore and the lists use the wide layout: a tablet in portrait gets a phone dashboard with 700 px wide panels. | low | D9 (where 768 belongs). | `shots/M-dashboard-768.png` | none (decided by D9) |

### J. Found by the gate (first phone run, 18 Dec 2026)

| Id | Screen | Width | What is wrong | Severity | Proposed fix | Picture | Guard entry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-29 | Alert history | 360, 390 | The page scrolls sideways (53 px at 360 and 23 px at 390 in the review run, about 40 px at 360 in the first): the last label of the timeline axis (`div.alert-timeline__axis > span`) reaches past the window, and the account menu opened there then stands 31 px past the right edge. The amount follows the time of day (the labels' text). Not seen by the audit's run, whose history had other times; `frames.known.json` lists the same axis at 360. | medium | Keep the axis' last label inside the axis (anchor it at its end, or clip the axis). `page-overflow-x` becomes blocking (`BLOCKING_RULES`) once this is fixed. Fixed in #715: on a phone a timeline row is its name above its strip, and the axis is a size container whose middle labels give way when it is narrow; the account menu stood out only because the page was wider. | none | `page-overflow-x` is blocking (`BLOCKING_RULES`), no entries; `e2e/alerting-layout.spec.ts` checks the axis at 360 and 390 px with its widest labels; the guard walks run at a fixed clock (`e2e/support/guard-clock.ts`) |
| M-30 | Dashboard toolbar overflow menu ("...") while editing, with the Add group (D7) | 360, 390 | In the dark theme the menu's items start 8 px left of their text's column (`button.menu__item` against `div.menu__label`), so the group heading "Add" and its entries do not line up. | low | Give the toolbar menu's headings and items the same inline start as the kit's Menu. | none | `edge-misaligned` `main.shell__main > div.menu.toolbar-menu__list` at 360 and 390 in `ui/e2e/glitch-rules.known.json` (state "dashboard add pane") |

### Long words and ids

No page cut a long word or id at the edge: names and ids either wrap (`overflow-wrap: anywhere` in headings and dialogs) or end with an ellipsis in one-line rows. Cut without an ellipsis were only the step labels of "Datenquelle hinzufügen" ("Verbindung", `li.ds-steps__step`), the "Paket" table head on the About page and the panel editor's back label (M-23). They need no own decision; the fixes are local.

## Gate: catching phone problems from now on

The page overflow rule works (no regressions found). What passed the gate while looking broken is
covered by no rule yet. Proposal, all in the existing guard specs so the pages and opened states
come from one list:

1. Run the glitch walk (`ui/e2e/glitch-rules.spec.ts`) and `layout-rules.spec.ts` at 360 and 390 px
   in a phone context (`isMobile: true`, `hasTouch: true`). Today 360 runs in a desktop context, so
   no `pointer: coarse` style is ever measured; 390 is not in `WIDTHS`.
2. New rules in `ui/e2e/support/layout-rules.ts` (judged like the others, with unit tests in
   `layout-rules.test.ts`), checked on every sweep page and every opened state at 360 and 390:
   - `page-overflow-x`: the document and `.shell__main` may not scroll sideways, and no element may
     reach past the viewport unless an ancestor clips or scrolls it. Blocking at once with an empty
     known list (it passes today).
   - `tabs-cut`: a `.tabs` or `.segmented-control` whose content is wider than its box. Known list
     seeded with M-1 to M-3.
   - `tap-target`: visible controls under 44 x 44 px in the phone context (inline links in running
     text and controls inside a `data-grid` table exempt). Seeded known list per element selector,
     not per page, so it stays short; a fix in the kit clears many at once.
   - `field-zoom`: a text field, select or editor with text under 16 px in the phone context.
   - `popup-outside-viewport` (exists) extended to sheets and result popups that are taller than
     the viewport without scrolling (M-17).
   - `table-sideways`: a table in a sideways scroller wider than the viewport, unless marked as a
     data grid (query results), which keeps scrolling with a pinned first column.
3. Visual baselines (kalzit-visual) at 390 in the phone context besides 360, so a change to a
   phone pattern shows as a picture diff.
4. `kit.test.ts`: a check that every `48rem` media or container query uses the one spelling of D9.
