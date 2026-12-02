# UI test kit on every interaction: findings for 0.8.5

Second run of our own UI test kit (`MouseWerk/ui-testkit`, `ui-testkit check`) against Kalzit,
run on 2026-12-01 and 2026-12-02. The first run (`ui-testkit-2026-11-30.md`, UT-1 to UT-22)
checked pages right after load; this one checks every interaction we have: each menu, dialog,
editor tab, result shape, form with its field errors and each empty, loading, error and no-rights
state is one named state, and the kit runs all its checks on that state. An audit only: nothing
is fixed here. Each finding is fixed in its own pull request and then marked fixed (with the
commit) or not fixed (with the reason or the release it moves to). File references are on
`791aaf6d` (`origin/main`). #477 (`af42fa50`) and #464 (`0d5a75ca`) landed after that commit, so
some cited lines have moved and the items they fix are marked for a re-check.

## How it ran

- Server: the release binary of `2df22028` (the UI is the same on `791aaf6d`, which changed only
  e2e files), started by the e2e global setup (`ui/e2e/global-setup.ts`) in a temporary data
  directory on a free port, never 3000. Seed: the e2e world (`createWorld`, `seedExtras` from
  `ui/e2e/sweep/pages.ts`) plus a dashboard with every panel type, a dashboard with rows and a
  panel on an unreachable PostgreSQL source, a library panel, a pinned dashboard, a service
  account, a JSON file source (documents), a Neo4j source answered with the UI tests' fake graph
  and the Tempo source answered with the trace fixture (both routed in the page, no database), and
  a viewer. Seed and kit config are not in the repository; they are kept with the run (see the
  last section).
- Kit: `C:/Users/klein/ui-testkit` on `fix/windows-build-and-false-positives` (its PR #1, version
  0.1.0), unchanged. A route entry with `name` and `setup(page)` makes the kit run its checks on
  the state that the setup reaches. No setup saves anything: dialogs and forms are opened, filled
  or tested, never submitted.
- Accounts: the e2e owner (246 states), the viewer (14 states) and signed out (14 states); UI in
  German, time zone Europe/Berlin.
- Matrix: Chromium, light and dark; every state at 360, 1024, 1440 and 3440; menus, popovers and
  dialogs also at 390, 768, 1920 and 2560 (some states only where they exist, for example the
  narrow bar below 1024 and the rail tools from 1024); all checks except `visual`.
- Allowed notices (`console.allow`, `network.allow`, each with its reason in the config): the
  CodeMirror CSP inline style, the pre-login 401 on `GET /api/me`, the headless GPU stall
  ("GPU stall due to ReadPixels") and the routed Neo4j source. States that provoke an error on
  purpose (refused request, unreachable source, failing test) ignore `console` and `network`. The
  false positives of the first run are `ignore` rules with their reasons.
- Commands (Git Bash, from the kit config folder):
  - `seed/start-seed.sh` (Playwright runs `uitk-seed.spec.ts` with `ui/e2e/global-setup.ts` and
    holds the server);
  - `run-kit.sh owner`, `run-kit.sh viewer`, `run-kit.sh signed-out`, each
    `node C:/Users/klein/ui-testkit/dist/cli.js check --config ui-testkit.config.ts --skip visual`;
  - `analyze.py`, `patterns.py` and `inventory.py` on the three `summary.json`; `theme_check.py` on
    the HTML reports; `verify.mts` and `capture.mts` (Playwright) to check findings by hand.

Result: 2 832 combinations (owner 2 576, viewer 136, signed out 120), 4 aborted (two graph states
at 360, see the inventory), 274 of 274 planned states reached, 45 954 raw findings. Per check
(raw, all accounts): focus 17 478, hover 12 566, touch-target 8 014, overlay 2 676, truncation
1 686, overlap 1 578, scroll 1 305, layout-shift 203, fixed-bar 170, axe 130, network 80,
horizontal-scroll 68; no console or theme findings. Almost all of it is one cause repeated over
widths and themes, a known item, or a kit false positive or kit bug (last sections; four kit
bugs alone make up about 25 000 focus, hover and overlay findings). After triage: 22 new
findings below.

Light really rendered light: of the screenshots of the viewer and signed-out reports, all 82
light ones have a mean grey of 234 to 248 and all 82 dark ones 20 to 39; the 940 screenshots of
the owner run split into 469 above 150 and 471 below 80, none in between.

| Id | Severity | Status |
|---|---|---|
| UI-1 | major | not fixed; target 0.8.5 |
| UI-2 | major | not fixed; target 0.8.5 |
| UI-3 | major | not fixed; target 0.8.5 |
| UI-4 | minor | not fixed; target 0.8.5 |
| UI-5 | minor | not fixed; target 0.8.5 |
| UI-6 | minor | not fixed; target 0.8.5 |
| UI-7 | minor | not fixed; target 0.8.5 |
| UI-8 | minor | not fixed; target 0.8.5 |
| UI-9 | minor | not fixed; target 0.8.5 |
| UI-10 | minor | not fixed; target 0.8.5 |
| UI-11 | minor | not fixed; target 0.8.5 |
| UI-12 | minor | not fixed; target 0.8.5 |
| UI-13 | minor | not fixed; target 0.8.5 |
| UI-14 | minor | not fixed; target 0.8.5 |
| UI-15 | polish | not fixed; target 0.8.5 |
| UI-16 | polish | not fixed; target 0.8.5 |
| UI-17 | polish | not fixed; target 0.8.5 |
| UI-18 | polish | not fixed; target 0.8.5 |
| UI-19 | polish | not fixed; target 0.8.5 |
| UI-20 | polish | not fixed; target 0.8.5 |
| UI-21 | polish | not fixed; target 0.8.5 |
| UI-22 | polish | not fixed; target 0.8.5 |

Severity: 3 major (UI-1 to UI-3), 11 minor (UI-4 to UI-14), 8 polish (UI-15 to UI-22). No
blocker.

## Findings

### UI-1 Kiosk and TV mode: the hidden app stays in the tab order (major)

- Where: dashboard in kiosk mode (`?kiosk=kiosk`) and TV mode (`?kiosk=tv`), all widths, both
  themes. States `dash-kiosk`, `dash-tv`. Check: focus (366 findings).
- Problem: kiosk and TV mode lay the dashboard over the app as a fixed layer
  (`ui/src/features/dashboards/dashboardTools.css:181-190`), but the top bar and sidebar
  underneath stay focusable. Verified by hand at 1440: after a click into the dashboard, the next
  four Tab stops are the sidebar toggle, search, "Neu" and help of the hidden top bar, all covered
  by the kiosk layer or its exit button; from the page start the whole sidebar (navigation, pins,
  account, resize handle) comes first. A keyboard user sees no focus for up to 20 stops (WCAG
  2.4.7, 2.4.11).
- Proposed fix: while a dashboard is in kiosk or TV mode, set `inert` on the shell's sidebar and
  top bar (`ui/src/shell/AppShell.tsx:484` already detects the mode), and give focus to the
  dashboard's first control when the mode starts.
- Status: not fixed; target 0.8.5

### UI-2 Report preview dialog wider than a phone (major)

- Where: Berichte > a report > "Vorschau", 360 and 390, both themes. State `rep-preview`. Checks:
  horizontal-scroll, overlay.
- Problem: the whole dialog is 94 px wider than the window, so its title, the file row and the
  buttons "Herunterladen" and "In neuem Tab öffnen" are cut off at the right (screenshot
  checked). The file name itself is already handled (`.report-file__name` has `min-width: 0`,
  an ellipsis and `title`, `ui/src/features/reports/reports.css:385-392`,
  `PreviewDialog.tsx:93`; `.report-file` and `.admin-dialog__footer` wrap). The cause is the
  dialog's size: `.admin-dialog__backdrop` is a grid with one implicit `auto` column and
  `place-items: center` (`ui/src/features/admin/admin.css:507-515`), and `.admin-dialog` has
  `width: min(32rem, 100%)` (`admin.css:517-528`). The percentage cannot resolve against an
  `auto` track that is itself sized from the content, so the column takes the dialog's
  min-content width, and that includes the full width of the `nowrap` file name (an ellipsis
  does not lower a min-content contribution). With the long name of this report the dialog grows
  past 358 px. Diagnosed from the CSS and the screenshot; confirm in the browser before the fix.
- Proposed fix: give the backdrop a definite column, `grid-template-columns: minmax(0, 32rem)`
  (and `minmax(0, 44rem)` for `--wide`), or set `.admin-dialog` to
  `width: min(32rem, 100vw - 2 * var(--space-4))` with `min-width: 0`; this covers every
  `admin-dialog`, not only the preview. Check with a long report name at 360.
- Status: not fixed; target 0.8.5

### UI-3 Graph canvas search scrolls sideways (major)

- Where: Explore graph result, search on the canvas (`f`), every width, both themes. State
  `g-canvas-search`. Check: horizontal-scroll (144 px at 360, also at 3440).
- Problem: `search.graph-search` (`ui/src/panels/graph/canvas/canvas.css:129-140`, a grid with
  `overflow: auto`) is narrower than its field row; the hit count "1 Treffer" overlaps the input
  and the panel gets a horizontal scroll bar (screenshot at 1440 checked). This is the main way
  to find a node on the canvas.
- Proposed fix: let the field row shrink (`min-width: 0` on the grid item, the count with
  `flex: none` outside the input's box) or put the count on its own line; then
  `overflow-x: hidden`.
- Status: not fixed; target 0.8.5

### UI-4 Panel menu and panel header in edit mode on phones (minor)

- Where: dashboard in edit mode, panel menu, 390 (menu) and 360/390 (header), both themes. State
  `dash-panel-menu-edit`. Checks: horizontal-scroll, overlay.
- Problem: the edit header (drag handle, size "12 × 8", "Bearbeiten", menu) does not fit at 360
  and 390, and the menu button is cut at the panel's edge (screenshot checked); this half is the
  open finding. The menu itself reached 422 px in a 390 px window in this run; #477 since places
  menus with `endAlignedLeft` (`ui/src/components/menuPlacement.ts:57-64`), which clamps them to
  the window, so that half is to re-check after `af42fa50`.
- Proposed fix: hide the size badge or move "Bearbeiten" into the panel menu below 48rem, so the
  header fits; re-check the menu's placement at 390 on main.
- Status: not fixed; target 0.8.5

### UI-5 Long dialogs keep their actions at the end of the scroll (minor)

- Where: Verwaltung > Anmeldung > "Anbieter hinzufügen" for LDAP, OpenID Connect and SAML
  (360 to 1920), Alerting > Kontaktpunkte > a contact point (all widths), both themes. States
  `set-signin-ldap-errors`, `set-signin-oidc-errors`, `set-signin-saml`,
  `al-contact-test-failed`. Check: overlay ("im Dialog liegt außerhalb des Fensters", about 300).
- Problem: the dialogs scroll inside themselves and "Verbindung testen", "Test senden" and
  "Speichern" sit at the end. After a failed test the error summary is at the top ("Verbindung
  fehlgeschlagen. 6 Felder prüfen."), the buttons are out of sight, and on the contact point the
  title scrolls away too. These are the explicit-Save forms (owner decision: one Save with a
  clear error per field), so their buttons matter most.
- Proposed fix: one sticky footer for long dialogs (`.admin-dialog` and `.dialog--large`) with the
  test and save buttons, and a sticky title; the error summary stays at the top.
- Status: not fixed; target 0.8.5

### UI-6 Verwaltung > Nutzung: layout shift and cut tile labels (minor)

- Where: Verwaltung > Nutzung, 1024 (shift), 360 and 1024 (labels), both themes. State
  `admin-usage`. Checks: layout-shift (CLS 0.52), truncation.
- Problem: the page shifts by CLS 0.52 when the usage cards arrive (`div.usage`,
  `section.usage-card`), the largest shift of the run. At 1024 four of five tile labels end in an
  ellipsis without a way to read them ("Aufrufe von Dashboa…", "Abfragen an Datenqu…",
  "Fehlerquote der Abfr…", "Treffer im Abfrage-C…"; `ui/src/features/usage/usage.css:65`).
- Proposed fix: render the cards with their size before the data (skeleton rows); let tile
  labels wrap to two lines instead of truncating.
- Status: not fixed; target 0.8.5

### UI-7 Data source kinds: descriptions cut without the full text (minor)

- Where: Datenquellen > "Datenquelle hinzufügen", the list of kinds next to every form, all
  widths, both themes. States `ds-kind-picker`, `ds-kind-search`, `ds-form-*` (31 states).
  Check: truncation (about 1 600).
- Problem: every kind's one-line description ends in an ellipsis ("Relationale Datenbank,
  Timescale…", "Metriken mit PromQL, auch aus Mimir…"); there is no `title` or other way to read
  it, and it is the text that tells a beginner which kind to pick.
- Proposed fix: allow two lines (`-webkit-line-clamp: 2`) and put the full text in `title`; at
  1440 the column has room for it.
- Status: not fixed; target 0.8.5

### UI-8 Explore history: entries named "{}" and names without their visible text (minor)

- Where: Explore > Verlauf, all widths, both themes. State `ex-history`. Check: axe
  label-content-name-mismatch (serious).
- Problem: the load buttons are named "In den Editor laden: {query}" from `queryPreview`
  (`ui/src/features/explore/HistoryPanel.tsx:184-190`); for a documents query the preview is
  `{}`, so the button is read as "In den Editor laden: {}". Their names also do not contain the
  visible text (source name and query), which breaks voice control.
- Proposed fix: name the button from its visible content (`aria-labelledby` on the source and
  query spans plus a hidden "In den Editor laden"), and show a readable preview for queries
  without text ("Alle Dokumente aus …").
- Status: not fixed; target 0.8.5

### UI-9 Dashboard rows: button names without their visible text (minor)

- Where: dashboard with rows in edit mode and the row settings, all widths, both themes. States
  `dash-rows-edit`, `dash-row-settings`. Check: axe label-content-name-mismatch (serious).
- Problem: the row buttons show "Zeile entfernen" and "Bearbeiten" but are named "Zeile „Umsatz“
  entfernen" and so on (`ui/src/features/dashboards/DashboardGrid.tsx:500-518`); the visible text
  is not part of the name (WCAG 2.5.3), so "Zeile entfernen" said aloud does not hit the button.
- Proposed fix: names that start with the visible text, for example "Zeile entfernen: Umsatz"
  (catalog keys `dashboardTools.rows.removeNamed` and `editNamed`).
- Status: not fixed; target 0.8.5

### UI-10 Start: hint link only told apart by its color (minor)

- Where: Start, 1024 to 3440, both themes (seen in the shell states, which run on Start). Check:
  axe link-in-text-block (serious).
- Problem: `.start__hint-link` (`ui/src/shell/shellUx.css:1701-1709`) sits in running text with
  `text-decoration: none`; only the accent color marks it as a link.
- Proposed fix: underline it (`text-decoration: underline` with the shared underline offset), as
  in the handbook's text links.
- Status: not fixed; target 0.8.5

### UI-11 More scroll areas without keyboard access (minor)

- Where: handbook search results `.hb-search__popup` (360 to 1920), the webhook example `pre` in
  the contact point dialog (360, 390), Verwaltung > Provisioning table card, server instances
  `.updates-table-wrap` and the security policy frame `.security-policy-frame` in Anmeldung (all
  360), the distribution panel `.dist` (1440); both themes. Check: axe
  scrollable-region-focusable (serious).
- Problem: same cause as UT-3 at five more places: the content scrolls, but a keyboard cannot
  reach it.
- Proposed fix: the shared treatment proposed for UT-3 (`tabIndex={0}`, role and name when the
  area overflows, neutral focus ring); the search popup can instead scroll the active option into
  view, which it partly does.
- Status: not fixed; target 0.8.5

### UI-12 Graph on phones: the details cover the canvas and its toolbar (minor)

- Where: Explore graph result with a node selected, two nodes with "Pfad finden", the style
  panel, 360 and 390, both themes. States `g-node-selected`, `g-two-selected-path`,
  `g-node-context-menu`, `g-style`. Checks: focus ("ist von <dd> verdeckt"), overlap.
- Problem: at 390 the node details ("Ada", ID, properties, Kennzahlen) cover almost the whole
  canvas, and focused toolbar buttons lie under the details sheet; the style panel does the same
  (screenshots checked). The selection can only be seen by closing the details.
- Proposed fix: below 48rem show the details as a bottom sheet with a peek height (title and
  type, expandable), and keep the toolbar above it. Re-check on main after `0d5a75ca` (#464
  reworks the floating bar and the list over the minimap).
- Status: not fixed; target 0.8.5

### UI-13 Focus rings cut at more places (minor)

- Where: about 40 places, all widths, both themes: the Explore graph schema tree ("Customer
  Knoten-Label", "Zeilen zeigen: …", "Zählen", "Aufbau zeigen"), data source kind links (1440),
  settings navigation (1024, 1440), handbook navigation and tables (1024 to 3440), the shortcut
  dialog's search and list, the step catalog's search, the buttons of the sign-in provider
  dialogs, Explore history entries, the trace search field, the graph details' links, panel menu
  buttons on rows. Check: focus ("Fokusring … wird von einem Rollbereich abgeschnitten", about
  3 100 without the sidebar's UT-12).
- Problem: same cause as UT-12 to UT-14: elements flush with the edge of a scroll container.
- Proposed fix: the one shared rule proposed in UT-14 (inset ring for focusable elements inside
  scroll containers); then re-run the focus check.
- Status: not fixed; target 0.8.5

### UI-14 Layout shifts on more pages (minor)

- Where (both themes): Dienstkonten with "Dienstkonto erstellen" (390 to 1024, CLS 0.11-0.20,
  `div.admin-sa-grid` "SCIM-Bereitstellung"), Datenquelle hinzufügen with a search (360, 0.32),
  an unreachable source's page (360, 0.21, `div.ds-edit__layout`), Einstellungen > Datenquellen
  (360, 0.14, query cache card), panel editor option search (1024, 0.11), audit log at 1024 and
  1440 (0.11-0.13, pager and date fields; extends UT-10, which saw 390), sign-in with passkey
  (360, 0.11). Check: layout-shift.
- Problem: cards and controls appear after the first paint and push the page, as in UT-7 to
  UT-10.
- Proposed fix: the treatment of UT-7 (placeholders with the final size until the data arrives).
- Status: not fixed; target 0.8.5

### UI-15 Trace rows: the error flag is cut by the span name (polish)

- Where: trace waterfall in Explore and on a dashboard, 360 to 1440, both themes. States
  `ex-trace-waterfall`, `ex-trace-span-events`, `ex-trace-dashboard`. Check: truncation.
- Problem: the flag "Fehler" is cut (11 % hidden), so the one red marker of an error span can be
  missed. The flag already has `flex: none` (`ui/src/panels/trace/trace.css:641-642`), but it
  sits inside the truncating `span.trace-row__name` (`ui/src/panels/trace/Waterfall.tsx:411`),
  so it is clipped together with the name.
- Proposed fix: move the flag out of `.trace-row__name` (a sibling after it), or let
  `.trace-row__operation` shrink with `min-width: 0` and an ellipsis so the flag keeps its room.
- Status: not fixed; target 0.8.5

### UI-16 Share dialog: the link field shows only part of the link (polish)

- Where: dashboard > Teilen > Link, all widths, both themes. State `dash-share-link`. Check:
  truncation.
- Problem: the read-only link field cuts the URL; time range and variables, which the dialog is
  about, are at the end and not visible.
- Proposed fix: a read-only field that wraps (textarea with `rows` fitted to the content) or the
  full link in `title`; the copy button stays.
- Status: not fixed; target 0.8.5

### UI-17 Bar gauge list scrolls sideways by 4 px (polish)

- Where: dashboard with every panel type, bar gauge, 1440, both themes. State
  `dash-graph-panels`. Check: horizontal-scroll.
- Problem: `ul.bargauge__list` overflows by 4 px and shows a horizontal scroll bar.
- Proposed fix: `min-width: 0` on the value column or `overflow-x: hidden` on the list.
- Status: not fixed; target 0.8.5

### UI-18 Menus stick out of the window while the page scrolls (polish)

- Where: organization menu and account menu, 360, both themes (owner and viewer). States
  `shell-org-switcher`, `viewer-user-menu`. Check: scroll ("ragt kurz aus dem Fenster").
- Problem: an open menu keeps its place while the page scrolls under it and briefly sticks out
  of the window before it is repositioned.
- Proposed fix: close menus on scroll of the page on phones, or reposition them in the same
  frame (`position: fixed` with the anchor's position updated on scroll).
- Status: not fixed; target 0.8.5

### UI-19 Dashboard edit toolbar on phones: "…" alone on its own line (polish)

- Where: dashboard in edit mode, 360 and 390, both themes (seen in the screenshots of
  `dash-panel-menu-edit`, not a kit check).
- Problem: the toolbar wraps so that the "…" button sits alone on a third line under "Dashboard
  speichern".
- Proposed fix: keep "…" in the row of "Dashboard speichern" (no wrap for the last group), or
  fold the refresh and share groups into "…" below 48rem.
- Status: not fixed; target 0.8.5

### UI-20 Panel editor table view shifts while scrolling (polish)

- Where: panel editor > Tabellenansicht, 1024 and 1440, both themes. State `pe-table-view`.
  Check: scroll (CLS 0.06 while scrolling, allowed 0.02).
- Problem: the virtual table's spacer rows (`tr.vt__spacer`) change height while rows are
  swapped, and the rows jump.
- Proposed fix: fixed row height for the virtual table, or compute the spacer from the measured
  height of the rows that left.
- Status: not fixed; target 0.8.5

### UI-21 Query completion list jumps while scrolling (polish)

- Where: panel editor, query completion, 768, both themes. State `pe-query-completion`. Check:
  scroll.
- Problem: the CodeMirror completion list sticks out of the window and moves (CLS 0.08) when
  the page scrolls with the list open.
- Proposed fix: close the completion on scroll of the page (CodeMirror `closeOnBlur` does not
  cover it) or keep the editor's scroll parent as the tooltip parent.
- Status: not fixed; target 0.8.5

### UI-22 Chart tooltip stays and jumps while scrolling (polish)

- Where: dashboard with a selected panel at 1024 and TV mode at 360, both themes. States
  `dash-panel-selected`, `dash-tv`. Check: scroll ("springt beim Rollen um 83 px").
- Problem: the time series tooltip (`div.floating-tooltip.ts__tooltip`) stays on screen when the
  page scrolls and jumps with it, detached from the point it describes.
- Proposed fix: hide the chart tooltip on scroll and on pointer leave.
- Status: not fixed; target 0.8.5

## Known items seen again

Not repeated above; the run confirms them in the interaction states too.

| Item | Seen in | Status |
|---|---|---|
| UT-1 Time picker clipped on the left at 1024 and 1440 | `dash-time-picker*`, `ex-time-picker` | fixed in af42fa50 (re-check) |
| UT-21 Time picker on phones: apply below the fold; calendar days out of the window at 360 to 768 | `dash-time-picker-calendar` | fixed in af42fa50 (re-check) |
| UT-2 Panel editor query options scroll sideways (62 px) | all `pe-*` states, 360 to 1024 | not fixed; target 0.8.5 |
| UT-3 Scroll areas in panels without keyboard access | `dash-graph-panels` | not fixed; target 0.8.5 |
| UT-4 Policy rows' names | `al-policy-row-menu`, `viewer-policies` | not fixed; target 0.8.5 |
| UT-5 Minimap toggle and "Wichtigste Knoten" overlap on phones; path controls over "Graph" at 390 and 768 | `g-*` | not fixed; re-check on main after 0d5a75ca |
| UT-6 Explore layout shift on load | all `ex-*` and `g-*` states, 768 to 1440 | not fixed; target 0.8.5 |
| UT-8 Account layout shift | `acc-*` | not fixed; target 0.8.5 |
| UT-9 Handbook layout shift | `handbook-*` | not fixed; target 0.8.5 |
| UT-10 Alert rule and audit layout shift | `al-rule-preview`, `admin-audit-*` | not fixed; target 0.8.5 (UI-14 adds widths) |
| UT-11 Panel header actions move the badge and the limit note | dashboard states, viewer | not fixed; target 0.8.5 |
| UT-12 to UT-14 Cut focus rings | sidebar pin buttons in 108 states, panel menus | not fixed; target 0.8.5 (UI-13 adds places) |
| UT-15 No focus ring on the query editor | 12 states with CodeMirror | not fixed; target 0.8.5 |
| UT-16 "Jetzt auswerten" under "Neu" | `al-rule-*`, 1440 | not fixed; target 0.8.5 |
| UT-17 Sticky side panels under the top bar | `al-rule-datasource-select`, `al-policy-edit`, handbook | not fixed; target 0.8.5 |
| UT-18 Touch targets below 44 px on phones | every state at 360 and 390 (8 014 raw), sign-in, public time picker | not fixed; target 0.8.5 |
| UT-19 Truncated addresses and summaries | `ds-list-selected`, `admin` | not fixed; target 0.8.5 |
| #464 Explore result height, split floating bar, content-sized tables and traces | graph and trace states | fixed in 0d5a75ca |

## Kit false positives and kit bugs

Not Kalzit problems. Kit bugs go to `MouseWerk/ui-testkit` as issues; false positives become
`ignore` rules (with these reasons) in the next run's config.

### Kit bugs

- **K1, HTML report lost at the size cap.** When `report.maxSizeMB` is reached, the reporter's
  `prune` (`src/reporter.ts:44-77`) drops attachments from `result.attachments`, including the
  screenshots attached with a body in a test step (`src/suite.ts:95`). Playwright's HTML reporter
  still references them through the step and stops with "Error: Unexpected, attachment not
  found"; `index.html` is not written. Hit by the owner run (cap reached after about 1 030 of
  2 576 tests; `summary.json` and `summary.md` are complete). Fix: drop only path attachments
  (traces), or keep the step references valid, or prune after the HTML reporter has copied.
- **K2, popups probed behind an open modal (14 186 findings: 1 850 overlay, 12 336 focus).**
  In a state with a modal dialog or the palette open, the overlay check still clicks triggers
  outside it (the organization switcher under the backdrop). The click hits the backdrop:
  "aria-expanded wechselt beim Öffnen nicht" (740), "Der Fokus liegt nicht im modalen Dialog …,
  sondern auf <body>" (about 700, the click on the backdrop blurs), and everything the kit then
  checks inside that "popup" with the prefix `[<button.org-switcher> …]`, among them a second
  focus walk of the whole page per state. Fix: probe only
  triggers inside the top-most modal or popup; skip triggers that are `inert`, behind a backdrop
  or not hit by `elementFromPoint`.
- **K3, hover under an open overlay (most of the 12 566 hover findings).** With a menu, dialog or
  popover open, the hover check moves over page elements under it and reports them as covered
  ("ist an seiner Mitte von … verdeckt") or as moving away ("schiebt das Element unter dem Zeiger
  weg"). Fix: in a state with an open overlay, hover only inside the overlay.
- **K4, focus walk with an open menu.** The focus check blurs the active element with script and
  then tabs from the start of the page (`src/checks.ts:309-330`). A script blur does not close a
  menu, so the menu stays open and the focus stops under it are reported covered
  (`shell-org-switcher`, `shell-user-menu`, viewer). Verified by hand: Tab in Kalzit's menus
  (account, organization, "Neu", panel menu, "Mehr") closes them and moves on. Fix: start the
  walk from the focused element, or press Escape first.
- **K5, pointer parked at (0, 0).** Before the focus and fixed-bar checks the kit moves the
  pointer to the top left corner. With the sidebar collapsed or in focus mode that is the edge
  that opens the sidebar on hover, so the sidebar covers Start and the kit reports content
  "hinter der fixen Leiste links" (170 fixed-bar findings) and covered focus stops. Verified: with
  the pointer elsewhere the rail is 56 px wide, and in focus mode the sidebar sits at -240 px with
  `visibility: hidden`. Fix: park the pointer outside interactive edges (bottom right, or off the
  page with `mouse.move(-1, -1)` where allowed).
- **K6, no HTML report for a large run.** A second owner run of 904 tests stayed under the size
  cap and still wrote no `index.html`: the HTML reporter stopped with "RangeError: Invalid string
  length". The findings and screenshots are attached with a body (in memory), and the report for
  this many tests grows past the longest string Node can build. Fix: attach findings and
  screenshots as files (`path`), or split the HTML report per route. Worked around by running
  the owner states again in chunks of 12 states, each with its own HTML report.

### Kit false positives

- **scroll, backdrops as sticky bars (about 1 180):** "Klebende Leisten überlagern sich" with
  `div.dialog-backdrop`, `div.admin-dialog__backdrop`, `div.palette__backdrop`,
  `div.shortcuts-help__backdrop`, `div.select-popup`, the toaster and the kiosk layer. A modal's
  backdrop covers the app on purpose. Ignore rule for backdrops and the toaster.
- **overlay, inputs "im Dialog außerhalb des Fensters" in internally scrolling dialogs (about
  400):** the inputs are in the dialog's own scroll area, which fits the window (as for the time
  picker in the first run). Only the hidden actions are a finding (UI-5).
- **overlay, step catalog list taller than the window (24):** as in the first run, the list is in
  the catalog's scroll container.
- **overlap, kind cards (about 1 400):** the data source kind card's link covers its description
  line, which is part of the card by design; the cut text itself is UI-7.
- **overlap, popups over page content (handbook search, menus, trace span sheet at 360):** a
  popup or sheet lies over the page on purpose.
- **focus, visually hidden radios in the visualization and analysis pickers (24):** native radios
  `input.picker__radio` are visually hidden and the ring is drawn on the card (the first run's
  ignore rule only matched the class `visually-hidden`).
- **network, provoked errors (80):** 422 on "Testmail senden" and the backup target test with an
  empty form (field errors shown), 502 on the Tempo schema before the setup's route applies and on
  the unreachable source's schema in the new panel (the seed has no default source, so the first
  source is the unreachable one), 404 on the unknown public link, and 429 on the report preview:
  five workers against one server hit the preview limit, which is by design. These states belong
  in the config's `ignore` list.
- **hover, panel title "verschiebt um 34 px":** as in the first run, the title shortens when the
  panel's actions appear; only the moving badge and note are UT-11.

## Not reached

All 274 planned states were reached. Two graph states could not be reached at 360: in
`g-two-selected-path` and `g-three-selected-how` the setup's click on "Pfad finden" or "Wie
hängen diese zusammen?" in the group "Auswerten" timed out at 360 (reached at all other widths).
The buttons are in the floating bar that #464 reworked; re-check on main after 0d5a75ca. Not covered: AI (off),
app plugins, the Grafana import, pattern builder, graph schema view and query plan (server only
on main, UI not yet merged), touch gestures, and the `visual` check.

## Counts

Raw findings per check and account (before triage):

| Check | Owner | Viewer | Signed out | All | Mostly |
|---|---:|---:|---:|---:|---|
| focus | 17 330 | 148 | 0 | 17 478 | K2 (12 336), UT-12 to UT-14 and UI-13, UI-1, K4 |
| hover | 12 314 | 220 | 32 | 12 566 | K3, UT-11 |
| touch-target | 7 440 | 376 | 198 | 8 014 | UT-18 |
| overlay | 2 676 | 0 | 0 | 2 676 | K2 (1 850), UI-5, time picker (#477) |
| truncation | 1 686 | 0 | 0 | 1 686 | UI-7, UI-6, UI-15, UI-16, UT-19 |
| overlap | 1 578 | 0 | 0 | 1 578 | kind cards (false positive), UT-5, UI-12 |
| scroll | 1 303 | 2 | 0 | 1 305 | backdrops (false positive), UI-18, UI-20 to UI-22, UT-17 |
| layout-shift | 199 | 2 | 2 | 203 | UT-6 to UT-10, UI-6, UI-14 |
| fixed-bar | 170 | 0 | 0 | 170 | K5 |
| axe | 122 | 8 | 0 | 130 | UI-8 to UI-11, UT-3, UT-4 |
| network | 72 | 0 | 8 | 80 | provoked errors (false positive) |
| horizontal-scroll | 68 | 0 | 0 | 68 | UT-2, UI-2, UI-3, UI-4, UI-17 |
| console, theme | 0 | 0 | 0 | 0 | |
| All | 44 958 | 756 | 240 | 45 954 | |

Combinations: owner 2 576 (179 without a finding, 4 aborted), viewer 136 (8 without a finding),
signed out 120 (84 without a finding).

Triaged findings per severity: blocker 0, major 3, minor 11, polish 8; plus 18 known items seen
again, 6 kit bugs and 8 kinds of false positives.

## Inventory

Each state with its path, widths and whether its setup finished ("reached"). Ids in paths are
shown as `:id`.

### Shell (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `shell-sidebar-collapsed` | `/` | 1024, 1440, 3440 | yes |
| `shell-focus-mode` | `/` | 1024, 1440, 3440 | yes |
| `shell-narrow-bar` | `/` | 360, 390, 768 | yes |
| `shell-command-palette` | `/` | all eight | yes |
| `shell-command-palette-results` | `/` | all eight | yes |
| `shell-new-menu` | `/` | all eight | yes |
| `shell-help-menu` | `/` | all eight | yes |
| `shell-shortcuts-dialog` | `/` | all eight | yes |
| `shell-user-menu` | `/` | all eight | yes |
| `shell-org-switcher` | `/` | all eight | yes |
| `shell-pin-menu` | `/` | 1024, 1440, 1920, 2560, 3440 | yes |
| `shell-toast` | `/dashboards/:id` | 1024, 1440, 1920, 2560, 3440 | yes |

### Dashboards (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `dash-view` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `dash-edit` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `dash-more-menu` | `/dashboards/:id` | all eight | yes |
| `dash-more-menu-edit` | `/dashboards/:id` | all eight | yes |
| `dash-refresh-menu` | `/dashboards/:id` | all eight | yes |
| `dash-share-options-menu` | `/dashboards/:id` | all eight | yes |
| `dash-json-model` | `/dashboards/:id` | all eight | yes |
| `dash-info-dialog` | `/dashboards/:id` | 1024, 1440, 1920, 2560, 3440 | yes |
| `dash-outline` | `/dashboards/:id` | 1024, 1440, 3440 | yes |
| `dash-variables-pane` | `/dashboards/:id` | 1024, 1440, 3440 | yes |
| `dash-add-pane` | `/dashboards/:id` | 1024, 1440, 1920, 2560, 3440 | yes |
| `dash-library-pick` | `/dashboards/:id` | 1024, 1440, 1920, 2560, 3440 | yes |
| `dash-panel-selected` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `dash-panel-after-drag` | `/dashboards/:id` | 1024, 1440, 3440 | yes |
| `dash-panel-after-resize` | `/dashboards/:id` | 1024, 1440, 3440 | yes |
| `dash-panel-menu` | `/dashboards/:id` | all eight | yes |
| `dash-panel-menu-edit` | `/dashboards/:id` | all eight | yes |
| `dash-panel-view` | `/dashboards/:id?viewPanel=p1` | 360, 1024, 1440, 3440 | yes |
| `dash-kiosk` | `/dashboards/:id?kiosk=kiosk` | 360, 1024, 1440, 3440 | yes |
| `dash-tv` | `/dashboards/:id?kiosk=tv` | 360, 1024, 1440, 3440 | yes |
| `dash-inspect` | `/dashboards/:id` | all eight | yes |
| `dash-panel-export` | `/dashboards/:id` | all eight | yes |
| `dash-copy-to` | `/dashboards/:id` | all eight | yes |
| `dash-annotation-add` | `/dashboards/:id` | all eight | yes |
| `dash-time-picker` | `/dashboards/:id` | all eight | yes |
| `dash-time-picker-calendar` | `/dashboards/:id` | all eight | yes |
| `dash-time-picker-search` | `/dashboards/:id` | all eight | yes |
| `dash-time-picker-invalid` | `/dashboards/:id` | all eight | yes |
| `dash-variable-open` | `/dashboards/:id` | all eight | yes |
| `dash-share-link` | `/dashboards/:id` | all eight | yes |
| `dash-share-public` | `/dashboards/:id` | all eight | yes |
| `dash-share-snapshot` | `/dashboards/:id` | all eight | yes |
| `dash-save-dialog` | `/dashboards/:id` | all eight | yes |
| `dash-save-as-dialog` | `/dashboards/:id` | all eight | yes |
| `dash-discard-confirm` | `/dashboards/:id` | 1024, 1440, 1920, 2560, 3440 | yes |
| `dash-settings-general` | `/dashboards/:id/settings?section=general` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-variables` | `/dashboards/:id/settings?section=variables` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-annotations` | `/dashboards/:id/settings?section=annotations` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-links` | `/dashboards/:id/settings?section=links` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-time` | `/dashboards/:id/settings?section=time` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-access` | `/dashboards/:id/settings?section=access` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-versions` | `/dashboards/:id/settings?section=versions` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-json` | `/dashboards/:id/settings?section=json` | 360, 1024, 1440, 3440 | yes |
| `dash-settings-variable-deps` | `/dashboards/:id/settings?section=variables` | 360, 1024, 1440, 3440 | yes |
| `dash-rows-view` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `dash-rows-expanded` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `dash-rows-edit` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `dash-row-settings` | `/dashboards/:id` | all eight | yes |
| `dash-library-page` | `/dashboards/library` | 360, 1024, 1440, 3440 | yes |
| `dash-graph-panels` | `/dashboards/:id` | 1440 | yes |

### Panel editor (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `pe-queries` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-steps` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-step-catalog` | `/dashboards/:id/panels/p1/edit` | all eight | yes |
| `pe-step-catalog-preview` | `/dashboards/:id/panels/p1/edit` | all eight | yes |
| `pe-query-completion` | `/dashboards/:id/panels/p1/edit` | all eight | yes |
| `pe-viz-picker` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-options-changed` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-overrides` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-options-search` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-table-view` | `/dashboards/:id/panels/p1/edit` | 360, 1024, 1440, 3440 | yes |
| `pe-discard-confirm` | `/dashboards/:id/panels/p1/edit` | all eight | yes |
| `pe-new-panel` | `/dashboards/:id/panels/new` | 360, 1024, 1440, 3440 | yes |
| `pe-linked-analysis-pick` | `/dashboards/:id/panels/new` | 360, 1024, 1440, 3440 | yes |

### Explore (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `ex-start-help` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-table` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-inspect` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-history` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-step-catalog` | `/explore?source=:id` | all eight | yes |
| `ex-save-analysis` | `/explore?source=:id` | all eight | yes |
| `ex-save-analysis-error` | `/explore?source=:id` | all eight | yes |
| `ex-add-to-dashboard` | `/explore?source=:id` | all eight | yes |
| `ex-export` | `/explore?source=:id` | all eight | yes |
| `ex-cheat-sheet` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-time-picker` | `/explore?source=:id` | all eight | yes |
| `ex-completion` | `/explore?source=:id` | all eight | yes |
| `ex-error-broken-source` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-documents` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-documents-schema` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-documents-projection` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-trace-search` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-trace-waterfall` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-trace-span-events` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `ex-trace-dashboard` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `ex-saved-analysis` | `/explore/saved/:id` | 360, 1024, 1440, 3440 | yes |

### Graph canvas (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `g-result` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-layout-menu` | `/explore?source=:id` | all eight | yes |
| `g-style` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-table-view` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-node-selected` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-two-selected-path` | `/explore?source=:id` | all eight | yes, not at 360 |
| `g-three-selected-how` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes, not at 360 |
| `g-important-nodes` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-minimap-open` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-minimap-folded` | `/explore?source=:id` | 360, 1024, 1440, 3440 | yes |
| `g-node-context-menu` | `/explore?source=:id` | all eight | yes |
| `g-canvas-search` | `/explore?source=:id` | all eight | yes |
| `g-view-history` | `/explore?source=:id` | all eight | yes |
| `g-more-tools` | `/explore?source=:id` | 360, 390, 768, 1024 | yes |
| `g-export-menu` | `/explore?source=:id` | all eight | yes |

### Alerting (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `al-rule-new` | `/alerting/rules/new` | 360, 1024, 1440, 3440 | yes |
| `al-rule-new-errors` | `/alerting/rules/new` | 360, 1024, 1440, 3440 | yes |
| `al-rule-preview` | `/alerting/rules/:id` | 360, 1024, 1440, 3440 | yes |
| `al-rule-datasource-select` | `/alerting/rules/new` | all eight | yes |
| `al-contact-new` | `/alerting/contact-points` | all eight | yes |
| `al-contact-row-menu` | `/alerting/contact-points` | all eight | yes |
| `al-contact-test-failed` | `/alerting/contact-points` | all eight | yes |
| `al-policy-row-menu` | `/alerting/policies` | all eight | yes |
| `al-policy-new-child` | `/alerting/policies/new?parent=:id` | 360, 1024, 1440, 3440 | yes |
| `al-policy-edit` | `/alerting/policies/:id` | 360, 1024, 1440, 3440 | yes |
| `al-silence-new` | `/alerting/silences?create=true` | all eight | yes |
| `al-silence-errors` | `/alerting/silences?create=true` | all eight | yes |

### Reports and sharing (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `rep-new` | `/reports/new?dashboard=:id` | 360, 1024, 1440, 3440 | yes |
| `rep-new-recipient-custom-schedule` | `/reports/new?dashboard=:id` | 360, 1024, 1440, 3440 | yes |
| `rep-recipient-suggestions` | `/reports/new?dashboard=:id` | all eight | yes |
| `rep-edit` | `/reports/:id` | 360, 1024, 1440, 3440 | yes |
| `rep-preview` | `/reports/:id` | all eight | yes |
| `share-admin-row-menu` | `/admin/shares` | all eight | yes |
| `share-admin-revoke` | `/admin/shares` | all eight | yes |
| `share-admin-expiry` | `/admin/shares` | all eight | yes |
| `share-admin-expiry-error` | `/admin/shares` | all eight | yes |
| `share-mine-row-menu` | `/settings/my-shares` | all eight | yes |

### Data sources (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `ds-kind-picker` | `/data-sources/new` | 360, 1024, 1440, 3440 | yes |
| `ds-kind-search` | `/data-sources/new` | 360, 1024, 1440, 3440 | yes |
| `ds-form-postgres` | `/data-sources/new?kind=postgres` | 360, 1024, 1440, 3440 | yes |
| `ds-form-mysql` | `/data-sources/new?kind=mysql` | 360, 1024, 1440, 3440 | yes |
| `ds-form-mssql` | `/data-sources/new?kind=mssql` | 360, 1024, 1440, 3440 | yes |
| `ds-form-sqlite` | `/data-sources/new?kind=sqlite` | 360, 1024, 1440, 3440 | yes |
| `ds-form-clickhouse` | `/data-sources/new?kind=clickhouse` | 360, 1024, 1440, 3440 | yes |
| `ds-form-clickhouse-native` | `/data-sources/new?kind=clickhouse_native` | 360, 1024, 1440, 3440 | yes |
| `ds-form-oracle` | `/data-sources/new?kind=oracle` | 360, 1024, 1440, 3440 | yes |
| `ds-form-bigquery` | `/data-sources/new?kind=bigquery` | 360, 1024, 1440, 3440 | yes |
| `ds-form-snowflake` | `/data-sources/new?kind=snowflake` | 360, 1024, 1440, 3440 | yes |
| `ds-form-databricks` | `/data-sources/new?kind=databricks` | 360, 1024, 1440, 3440 | yes |
| `ds-form-prometheus` | `/data-sources/new?kind=prometheus` | 360, 1024, 1440, 3440 | yes |
| `ds-form-graphite` | `/data-sources/new?kind=graphite` | 360, 1024, 1440, 3440 | yes |
| `ds-form-influxdb` | `/data-sources/new?kind=influxdb` | 360, 1024, 1440, 3440 | yes |
| `ds-form-loki` | `/data-sources/new?kind=loki` | 360, 1024, 1440, 3440 | yes |
| `ds-form-tempo` | `/data-sources/new?kind=tempo` | 360, 1024, 1440, 3440 | yes |
| `ds-form-jaeger` | `/data-sources/new?kind=jaeger` | 360, 1024, 1440, 3440 | yes |
| `ds-form-mongodb` | `/data-sources/new?kind=mongodb` | 360, 1024, 1440, 3440 | yes |
| `ds-form-elasticsearch` | `/data-sources/new?kind=elasticsearch` | 360, 1024, 1440, 3440 | yes |
| `ds-form-opensearch` | `/data-sources/new?kind=opensearch` | 360, 1024, 1440, 3440 | yes |
| `ds-form-file` | `/data-sources/new?kind=file` | 360, 1024, 1440, 3440 | yes |
| `ds-form-http-json` | `/data-sources/new?kind=http_json` | 360, 1024, 1440, 3440 | yes |
| `ds-form-neo4j` | `/data-sources/new?kind=neo4j` | 360, 1024, 1440, 3440 | yes |
| `ds-form-memgraph` | `/data-sources/new?kind=memgraph` | 360, 1024, 1440, 3440 | yes |
| `ds-form-tigergraph` | `/data-sources/new?kind=tigergraph` | 360, 1024, 1440, 3440 | yes |
| `ds-form-redis` | `/data-sources/new?kind=redis` | 360, 1024, 1440, 3440 | yes |
| `ds-form-arangodb` | `/data-sources/new?kind=arangodb` | 360, 1024, 1440, 3440 | yes |
| `ds-form-gremlin` | `/data-sources/new?kind=gremlin` | 360, 1024, 1440, 3440 | yes |
| `ds-form-couchbase` | `/data-sources/new?kind=couchbase` | 360, 1024, 1440, 3440 | yes |
| `ds-form-field-errors` | `/data-sources/new?kind=postgres` | 360, 1024, 1440, 3440 | yes |
| `ds-form-test-failed` | `/data-sources/new?kind=postgres` | 360, 1024, 1440, 3440 | yes |
| `ds-existing-test-ok` | `/data-sources/:id` | 360, 1024, 1440, 3440 | yes |
| `ds-broken-source` | `/data-sources/:id` | 360, 1024, 1440, 3440 | yes |
| `ds-list-selected` | `/data-sources` | 360, 1024, 1440, 3440 | yes |

### Verwaltung (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `set-appearance` | `/settings/appearance` | 360, 1024, 1440, 3440 | yes |
| `set-general` | `/settings/general` | 360, 1024, 1440, 3440 | yes |
| `set-network` | `/settings/network` | 360, 1024, 1440, 3440 | yes |
| `set-cors` | `/settings/cors` | 360, 1024, 1440, 3440 | yes |
| `set-security` | `/settings/security` | 360, 1024, 1440, 3440 | yes |
| `set-sharing` | `/settings/sharing` | 360, 1024, 1440, 3440 | yes |
| `set-signin` | `/settings/signin` | 360, 1024, 1440, 3440 | yes |
| `set-registration` | `/settings/registration` | 360, 1024, 1440, 3440 | yes |
| `set-email` | `/settings/email` | 360, 1024, 1440, 3440 | yes |
| `set-datasources` | `/settings/datasources` | 360, 1024, 1440, 3440 | yes |
| `set-map` | `/settings/map` | 360, 1024, 1440, 3440 | yes |
| `set-plugins` | `/settings/plugins` | 360, 1024, 1440, 3440 | yes |
| `set-ai` | `/settings/ai` | 360, 1024, 1440, 3440 | yes |
| `set-alerting` | `/settings/alerting` | 360, 1024, 1440, 3440 | yes |
| `set-reports` | `/settings/reports` | 360, 1024, 1440, 3440 | yes |
| `set-storage` | `/settings/storage` | 360, 1024, 1440, 3440 | yes |
| `set-backups` | `/settings/backups` | 360, 1024, 1440, 3440 | yes |
| `set-updates` | `/settings/updates` | 360, 1024, 1440, 3440 | yes |
| `set-organization` | `/settings/organization` | 360, 1024, 1440, 3440 | yes |
| `set-org-sharing` | `/settings/org-sharing` | 360, 1024, 1440, 3440 | yes |
| `set-org-ai` | `/settings/org-ai` | 360, 1024, 1440, 3440 | yes |
| `set-org-alerting` | `/settings/org-alerting` | 360, 1024, 1440, 3440 | yes |
| `set-org-reports` | `/settings/org-reports` | 360, 1024, 1440, 3440 | yes |
| `set-org-plugins` | `/settings/org-plugins` | 360, 1024, 1440, 3440 | yes |
| `set-org-apps` | `/settings/org-apps` | 360, 1024, 1440, 3440 | yes |
| `set-profile` | `/settings/profile` | 360, 1024, 1440, 3440 | yes |
| `set-account-security` | `/settings/account-security` | 360, 1024, 1440, 3440 | yes |
| `set-my-shares` | `/settings/my-shares` | 360, 1024, 1440, 3440 | yes |
| `set-shortcuts` | `/settings/shortcuts` | 360, 1024, 1440, 3440 | yes |
| `set-transfer` | `/settings/transfer` | 360, 1024, 1440, 3440 | yes |
| `set-about` | `/settings/about` | 360, 1024, 1440, 3440 | yes |
| `admin` | `/admin` | 360, 1024, 1440, 3440 | yes |
| `admin-members` | `/admin/members` | 360, 1024, 1440, 3440 | yes |
| `admin-teams` | `/admin/teams` | 360, 1024, 1440, 3440 | yes |
| `admin-team` | `/admin/teams/:id` | 360, 1024, 1440, 3440 | yes |
| `admin-roles` | `/admin/roles` | 360, 1024, 1440, 3440 | yes |
| `admin-role` | `/admin/roles/:id` | 360, 1024, 1440, 3440 | yes |
| `admin-role-new` | `/admin/roles/new` | 360, 1024, 1440, 3440 | yes |
| `admin-service-accounts` | `/admin/service-accounts` | 360, 1024, 1440, 3440 | yes |
| `admin-audit` | `/admin/audit` | 360, 1024, 1440, 3440 | yes |
| `admin-usage` | `/admin/usage` | 360, 1024, 1440, 3440 | yes |
| `admin-provisioning` | `/admin/provisioning` | 360, 1024, 1440, 3440 | yes |
| `admin-server-users` | `/admin/server/users` | 360, 1024, 1440, 3440 | yes |
| `admin-server-orgs` | `/admin/server/organizations` | 360, 1024, 1440, 3440 | yes |
| `admin-server-updates` | `/admin/server/updates` | 360, 1024, 1440, 3440 | yes |
| `admin-server-instances` | `/admin/server/instances` | 360, 1024, 1440, 3440 | yes |
| `admin-server-audit` | `/admin/server/audit` | 360, 1024, 1440, 3440 | yes |
| `set-email-form` | `/settings/email` | 360, 1024, 1440, 3440 | yes |
| `set-email-errors` | `/settings/email` | 360, 1024, 1440, 3440 | yes |
| `set-signin-add-provider` | `/settings/signin` | all eight | yes |
| `set-signin-oidc-errors` | `/settings/signin` | all eight | yes |
| `set-signin-ldap-errors` | `/settings/signin` | all eight | yes |
| `set-signin-saml` | `/settings/signin` | all eight | yes |
| `set-signin-local-2fa` | `/settings/signin` | 360, 1024, 1440, 3440 | yes |
| `set-backups-form-error` | `/settings/backups` | 360, 1024, 1440, 3440 | yes |
| `set-plugins-catalog` | `/settings/plugins#catalog` | 360, 1024, 1440, 3440 | yes |
| `set-plugins-trust` | `/settings/plugins#trust` | 360, 1024, 1440, 3440 | yes |
| `admin-user-new` | `/admin/server/users` | all eight | yes |
| `admin-member-add` | `/admin/members` | all eight | yes |
| `admin-invite` | `/admin/members` | all eight | yes |
| `admin-member-row-menu` | `/admin/members` | all eight | yes |
| `admin-team-new` | `/admin/teams` | all eight | yes |
| `admin-team-add-member` | `/admin/teams/:id` | all eight | yes |
| `admin-sa-create` | `/admin/service-accounts` | all eight | yes |
| `admin-sa-detail` | `/admin/service-accounts` | 360, 1024, 1440, 3440 | yes |
| `admin-sa-token-dialog` | `/admin/service-accounts` | all eight | yes |
| `admin-audit-filter-error` | `/admin/audit` | 360, 1024, 1440, 3440 | yes |
| `admin-audit-action-filter` | `/admin/audit` | all eight | yes |

### Account (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `acc-password-errors` | `/settings/profile` | 360, 1024, 1440, 3440 | yes |
| `acc-sign-out-everywhere` | `/settings/profile` | all eight | yes |
| `acc-passkey-add` | `/settings/account-security` | all eight | yes |
| `acc-second-factor` | `/settings/account-security` | all eight | yes |
| `handbook-overview` | `/handbook/overview` | 360, 1024, 1440, 3440 | yes |
| `handbook-search` | `/handbook/overview` | all eight | yes |

### States (owner)

| State | Path | Widths | Reached |
|---|---|---|---|
| `state-members-error` | `/admin/members` | 360, 1024, 1440, 3440 | yes |
| `state-members-loading` | `/admin/members` | 360, 1024, 1440, 3440 | yes |
| `state-explore-no-sources` | `/explore` | 360, 1024, 1440, 3440 | yes |
| `state-dashboard-panel-error` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |

### Viewer (viewer)

| State | Path | Widths | Reached |
|---|---|---|---|
| `viewer-start` | `/` | 360, 1024, 1440, 3440 | yes |
| `viewer-dashboard` | `/dashboards/:id` | 360, 1024, 1440, 3440 | yes |
| `viewer-panel-menu` | `/dashboards/:id` | all eight | yes |
| `viewer-more-menu` | `/dashboards/:id` | all eight | yes |
| `viewer-explore-denied` | `/explore` | 360, 1024, 1440, 3440 | yes |
| `viewer-reports-denied` | `/reports` | 360, 1024, 1440, 3440 | yes |
| `viewer-alerting` | `/alerting` | 360, 1024, 1440, 3440 | yes |
| `viewer-policies` | `/alerting/policies` | 360, 1024, 1440, 3440 | yes |
| `viewer-contact-points` | `/alerting/contact-points` | 360, 1024, 1440, 3440 | yes |
| `viewer-audit-denied` | `/admin/audit` | 360, 1024, 1440, 3440 | yes |
| `viewer-settings-server-denied` | `/settings/general` | 360, 1024, 1440, 3440 | yes |
| `viewer-trash-denied` | `/dashboards/trash` | 360, 1024, 1440, 3440 | yes |
| `viewer-data-sources` | `/data-sources` | 360, 1024, 1440, 3440 | yes |
| `viewer-user-menu` | `/` | all eight | yes |

### Sign-in (signed-out)

| State | Path | Widths | Reached |
|---|---|---|---|
| `login` | `/login` | 360, 1024, 1440, 3440 | yes |
| `login-empty-errors` | `/login` | 360, 1024, 1440, 3440 | yes |
| `login-wrong-password` | `/login` | 360, 1024, 1440, 3440 | yes |
| `login-server-down` | `/login` | 360, 1024, 1440, 3440 | yes |
| `login-passkey` | `/login` | 360, 1024, 1440, 3440 | yes |
| `register-off` | `/register` | 360, 1024, 1440, 3440 | yes |
| `register-on` | `/register` | 360, 1024, 1440, 3440 | yes |
| `register-sent` | `/register` | 360, 1024, 1440, 3440 | yes |
| `reset-off` | `/reset-password` | 360, 1024, 1440, 3440 | yes |
| `reset-on` | `/reset-password` | 360, 1024, 1440, 3440 | yes |
| `public-dashboard` | `/public/dashboards/:token` | 360, 1024, 1440, 3440 | yes |
| `public-dashboard-time-picker` | `/public/dashboards/:token` | all eight | yes |
| `public-snapshot` | `/public/snapshots/:token` | 360, 1024, 1440, 3440 | yes |
| `public-link-unavailable` | `/public/dashboards/:token` | 360, 1024, 1440, 3440 | yes |

Planned 274 states (owner 246, viewer 14, signed out 14), reached 274; `g-two-selected-path` and
`g-three-selected-how` not at 360.

## Where the run is kept

On the machine that ran it, in `C:/Users/klein/kz-ci/ui-testkit/kalzit-interactions-2026-12-01/`:
the kit config with every state's setup (`ui-testkit.config.ts`), the seed (`seed/`), the scripts
above, the three `summary.json` and `summary.md`, the grouped patterns, and the HTML reports
(1.96 GB): viewer and signed out in one report each; owner from a second run in 21 reports of 12
states each (K1, K6), with one trace per state for the first 84 states (chunks 01 to 07) and
none for the rest, to stay under 2 GB. The findings above come from the first owner run.
