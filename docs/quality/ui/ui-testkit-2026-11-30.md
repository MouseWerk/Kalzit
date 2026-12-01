# UI test kit run on Kalzit: findings for 0.8.5

First run of our own UI test kit (`MouseWerk/ui-testkit`, Playwright-based, `ui-testkit check`)
against Kalzit, prepared on 2026-11-30 and run on 2026-12-01 on `origin/main` at `a1a24544`. An
audit only: nothing is fixed here. Each finding is fixed in its own pull request and then marked
fixed (with the commit) or not fixed (with the reason or the release it moves to). File
references are on `a1a24544`.

## How it ran

- Server: the release binary of `a1a24544`, started by the e2e global setup
  (`ui/e2e/global-setup.ts`) in a temporary data directory on a free port, with the e2e seed
  (`createWorld`, `seedExtras` from `ui/e2e/sweep/pages.ts`) plus a dashboard with every panel
  type, a JSON file source (documents) and a Neo4j source whose answers are the UI tests' fake
  graph (routed in the page, no Neo4j). Signed in as the generated e2e owner, UI in German.
- Matrix: Chromium, light and dark, widths 360, 390, 768, 1024, 1440, 1920, 2560 and 3440; all
  checks except `visual`. 33 routes, 528 combinations.
- Signed in (31 routes): Start, dashboards list, a dashboard in view, the all-panel-types
  dashboard, a dashboard in edit mode, the panel editor, Explore with a table, a graph and a
  documents result, saved analyses, alerting (rules, a rule, contact points, policies, silences),
  reports (list and a report), data sources (list and a source), Verwaltung > Freigaben,
  Konto > Meine Freigaben, Verwaltung (overview, members, teams, roles, server users, audit),
  settings (general, appearance), account, handbook.
- Signed out (2 routes): sign-in, a public dashboard link.
- Theme: `data-theme` on `<html>` and the storage key `kalzit.theme` (`ui/src/theme/theme.ts`).
  Masked as volatile: `time` and `[data-relative-time]`.

Raw result: 4 473 findings in 528 combinations (0 aborted), 265 distinct messages after removing
ids and numbers. Per check (raw): touch-target 1 660, focus 869, overlap 742, overlay 498, theme
248, console 138, hover 106, truncation 58, layout-shift 48, scroll 42, axe 32, network 16,
fixed-bar 10, horizontal-scroll 6. Most of it is one cause repeated across widths and themes, or
a kit false positive (see the last section). After triage: 22 real findings below, plus the five
known Explore graph issues in #464.

| Id | Where (route, width, theme, element) | Check | Severity | Proposed fix | Status |
|---|---|---|---|---|---|
| UT-1 | Dashboard view and edit (1024, 1440), Explore (1024); both themes; time range picker `.time-picker` | overlay | major | Clipped on the left at 1024 and 1440 (dashboard) and 1024 (Explore); the calendar, inputs and apply on the right stay usable. The popover is anchored to the trigger's right edge with a fixed width (`ui/src/features/dashboards/RangePopover.tsx:125-126`, `toolbar.css:489-503`) and opens up to 162 px past the window's left edge: the quick ranges and their search are cut off on the most common laptop widths. Clamp the left edge to the page gutter (compute `--popover-right` from `min(box.right, innerWidth - gutter)` and the width, or flip to left-anchored when it does not fit). | not fixed; target 0.8.5 |
| UT-2 | Panel editor (360, 390, 1024); both; query options row in `#…-queries`, toggle "Abfrage-Optionen Punkte: Automatisch (1.000) …" | horizontal-scroll | major | The query list scrolls sideways by 62 px because the one-line summary of the query options does not shrink. Let `.option-group__toggle` text wrap or ellipsize with `min-width: 0` on its text (`ui/src/features/dashboards/panelEditor.css:104-117`). | not fixed; target 0.8.5 |
| UT-3 | All-panel-types dashboard (all widths); both; pie chart legend `.viz-legend--list`, distribution panel `.dist`, document panel `.doc-card` | axe (scrollable-region-focusable, serious) | major | Scrolling regions inside panels cannot be reached by keyboard. Give them `tabIndex={0}`, a role and a name when they overflow (`ui/src/panels/viz.css:208`, `ui/src/panels/distribution/index.tsx:185`, `ui/src/panels/document/index.tsx:195`), with the neutral focus ring. | not fixed; target 0.8.5 |
| UT-4 | Alerting > Richtlinien (all widths); both; tree rows `div.alert-prow[role=treeitem]` | axe (label-content-name-mismatch, serious) | major | The row's `aria-label` (`name, where`) does not contain its visible text (`ui/src/features/alerting/PoliciesPage.tsx:535`). Name the row from its visible name with `aria-labelledby` and move the rest to `aria-describedby`. | not fixed; target 0.8.5 |
| UT-5 | Explore graph and graph panels (360, 390); both; buttons "Minikarte einblenden" and "Wichtigste Knoten" | overlap | major | The two graph controls overlap by 30 x 26 px on phones. Let the control row wrap or move the minimap toggle into the overflow menu below 48rem. Re-check after #464 (floating bar), which reworks this bar. | not fixed; target 0.8.5 |
| UT-6 | Explore with a SQLite and a JSON source (360-1440); both; `section.help-start`, `fieldset.pipeline__projection`, `.explore__rail` | layout-shift | major | CLS 0.11-0.30 on load: the "Hier anfangen" card, the projection fieldset and the rail appear after the page has drawn and push the editor and result down. Reserve their space from the first render (render the card and rail skeletons with their size, or decide on them before the first paint). | not fixed; target 0.8.5 |
| UT-7 | Start (360, 390, 768); both; sections "Überblick", "Schnellstart", "Favoriten", "Zuletzt geöffnet" | layout-shift | minor | CLS 0.18-0.28: sections grow when their data arrives. Fixed-height placeholders per section until the lists load. | not fixed; target 0.8.5 |
| UT-8 | Account (768-2560); both; sections "Passwort", "Sitzungen", "Deine Rechte" | layout-shift | minor | CLS 0.17-0.25: sessions and rights load later and push the password section. Placeholders with the sections' size, or render the sections in a stable order with skeleton rows. | not fixed; target 0.8.5 |
| UT-9 | Handbook (360-1024); both; `nav.hb-toc`, `footer.hb-footer`, `div.hb-main` | layout-shift | minor | CLS 0.23-0.36: the table of contents and the next-page footer appear after the article. Render them with the page or reserve their height. | not fixed; target 0.8.5 |
| UT-10 | Alert rule editor (390-1024), alert list (360), audit filters (390); both | layout-shift | minor | CLS 0.12-0.19: the rule's steps, the alert toolbar and the audit date fields shift when the data or the field widths arrive. Same treatment as UT-7. | not fixed; target 0.8.5 |
| UT-11 | Dashboard view (360, 390, 768); both; panel header, alert badge "Alert-Regeln: OK (1)" and note "Grenze 1.000.000" | hover | minor | When the pointer enters a panel the hidden actions take 34 px, so the badge and the limit note slide away from under the pointer (the hover target moves; possible flicker). Keep the actions from moving other header content: lay them over the title's end (`ui/src/features/dashboards/dashboards.css:756-776`) or reserve their width while the badge is shown. | not fixed; target 0.8.5 |
| UT-12 | Every signed-in page (1024-3440); both; sidebar button "Dashboard anheften" `.shell__pin-add` | focus | minor | Its focus ring is cut by the sidebar's scroll container (`ui/src/shell/shellUx.css:399-425`). Draw the ring inset (negative `outline-offset`) or give the scroll container padding of the ring's width. | not fixed; target 0.8.5 |
| UT-13 | Dashboards (all widths); both; panel menu buttons "Panelmenü von …" and breadcrumb links `.breadcrumbs__link.truncate` | focus | minor | Rings cut by the header's `overflow: hidden` (`dashboards.css:756-760`) and by the truncating breadcrumb link. Inset ring, or clip with `overflow: clip` plus `overflow-clip-margin` of the ring's width. | not fixed; target 0.8.5 |
| UT-14 | Lists and forms (various widths); both: Explore schema tree (`summary` "… Tabelle", "Zeilen zeigen"), step search input, members row, policy rows, settings navigation (1024-1920), panel editor option toggles, data source form buttons (1024), report fields, handbook tables and links | focus | minor | Same cause as UT-12 at 20 places: elements flush with a scroll container's edge. One shared rule in the base styles for focusable elements inside scroll containers (inset ring), then re-run the kit's focus check. | not fixed; target 0.8.5 |
| UT-15 | Explore, panel editor, alert rule (all widths); both; query editor `.cm-content` | focus | minor | The query editor shows no focus ring when tabbed into, only the caret. Add the neutral ring on `.cm-editor:has(.cm-content:focus-visible)`. | not fixed; target 0.8.5 |
| UT-16 | Alert rule (1440, 1920); both; "Jetzt auswerten" covered by "Neu" | focus | minor | The focused button lies under another button in the preview's header. Let the header's buttons wrap instead of overlapping. | not fixed; target 0.8.5 |
| UT-17 | Alert rule (1440-3440), report (2560, 3440), handbook (1024-3440); both; sticky `aside.alert-editor__side`, `div.hb-side` | scroll | minor | Sticky side panels slide 6-49 px under the top bar while scrolling: their `top` ignores the top bar's height (`ui/src/features/alerting/alerting.css:602-604`). Use the top bar's height token plus the gap as `top`. | not fixed; target 0.8.5 |
| UT-18 | Every page (360, 390); both: sidebar links 34 x 32, sub-links 32 high, account button 40 x 32, search 32 x 32, breadcrumbs 19.5 high; public dashboard toolbar 32 high; sign-in fields and buttons 42 high, "Passwort vergessen?" 19.5 high | touch-target | minor | Below the kit's 44 px (WCAG 2.5.5 AAA, platform guidance); all meet WCAG 2.2 AA (24 px). Fold into the mobile navigation (owner decision 2026-11-25: slim top bar and drawer below 48rem, board first) and raise controls to 44 px below 48rem. | not fixed; target 0.8.5 |
| UT-19 | Data sources (all widths), Verwaltung overview (360, 390); both; `.ds-table__address`, `.admin-row__summary`, `.ds-tile__note` | truncation | minor | Text ends in an ellipsis with no way to read it in full. Add `title` with the full text (address), let the summaries wrap to two lines on phones. | not fixed; target 0.8.5 |
| UT-20 | Settings > Darstellung (1024-3440); both; language select locked by the environment | overlay | polish | The locked select cannot open but still says `aria-disabled="false"` and `aria-haspopup="listbox"` (seen in the DOM by hand; the kit only reports that it opens nothing and `aria-expanded` stays false; confirm the lock comes from the environment variable and not a fault before the fix). Set `aria-disabled="true"` when locked, so assistive technology and tools agree with what it does. | not fixed; target 0.8.5 |
| UT-21 | Dashboard, Explore, panel editor (360-768); both; time range picker | overlay | polish | On phones the picker scrolls inside itself (content 758 px in 611 px at 390), so "Zeitraum übernehmen", copy and paste sit below the fold. Keep the apply row sticky at the picker's bottom. | not fixed; target 0.8.5 |
| UT-22 | Data sources (360, 390); both; "Alle gezeigten Quellen auswählen" checkbox | focus | polish | Reported as focused but scrolled out of its scroll container. To verify by hand; if confirmed, keep the selection column in view (sticky first column). | not fixed; target 0.8.5 |

Severity: 6 major (UT-1 to UT-6), 13 minor (UT-7 to UT-19), 3 polish (UT-20
to UT-22).

## Known and in progress in #464

These Explore graph issues are being fixed in #464 (`fix/explore-result-height`) and are not
repeated above. The kit's checks do not reach most of them (they need interaction with the
canvas); UT-5 may be the same cause as the split floating bar.

| Item | Status |
|---|---|
| Explore graph result squeezed to 24rem | in progress in #464 |
| Box-selection frame stays after the selection | in progress in #464 |
| Floating bar split in two | in progress in #464 |
| List covering the minimap | in progress in #464 |
| Bright panel edge lines | in progress in #464 |

## Kit false positives

Not Kalzit problems; each with the reason. They should become `ignore` rules (with these reasons)
in the kit config for the next run, or fixes in the kit.

- **theme (248, every signed-in page in light):** "Helles Thema greift nicht: Seitenhintergrund
  rgb(18, 18, 18)". The page is light. The kit cannot parse `oklch()` backgrounds (Kalzit's
  tokens), treats the body as transparent and falls back to dark because its `/dark/` test
  matches `color-scheme: light dark`. Kit fix: parse `oklch()`/`color()` via a canvas or
  `CSS.supports`, and check the resolved `color-scheme`, not the substring. The app also replaces
  the stored `kalzit.theme` with the account's theme (`system`) after sign-in; with the emulated
  color scheme that still renders the requested theme. Verified on 2026-12-01: of the 265
  screenshots of the signed-in run, 136 are light (mean grey above 150) and 129 dark (below 80),
  so the light runs did render the light theme.
- **console, CSP inline style (64; Explore, panel editor, alert rule):** CodeMirror writes its
  styles into a `<style>` element that `style-src 'self'` refuses; Kalzit mirrors them into a
  constructed style sheet, and the e2e console guard allows exactly this notice
  (`ui/e2e/support/test.ts:27-37`).
- **console, WebGL "GPU stall due to ReadPixels" (74; graph canvas):** a driver performance
  message from headless Chromium's software GL when Sigma reads pixels for hit testing; not
  visible to users.
- **network, 401 on `GET /api/me` (16; sign-in):** expected before sign-in (`ui/README.md`,
  "Expected browser console entry").
- **overlap, navigation disclosure (620; every page from 1024):** the "Bereiche: Explore" and
  "Bereiche der Verwaltung" toggles sit inside their link's row by design.
- **overlap, controls over a canvas (about 90; graph and map panels):** zoom, minimap and
  "Wichtigste Knoten" buttons, the map attribution and scale are layered over the interactive
  stage on purpose. The overlap of two buttons with each other (UT-5) is real.
- **overlap, password toggle (16; sign-in):** the show-password button sits inside the field by
  design.
- **Skip links (hover, fixed-bar, scroll, touch-target; about 100):** "Zum Inhalt springen",
  "Zum Inhalt" and "Zum Artikel springen" are hidden until focused (behind the top bar or 2 x 2
  px); the focus check finds them visible when focused.
- **focus, visually hidden inputs (51; Freigaben filters, theme variant tiles, share dialog):**
  native radio inputs are visually hidden and the focus is drawn on their label.
- **hover, panel title "verschiebt um 34 px" (from 1024):** the title gets shorter (ellipsis)
  when the panel's actions appear; intended (`dashboards.css:748-753`). Only the moving badge and
  note are a finding (UT-11).
- **overlay, elements "außerhalb des Fensters" in the time picker on phones (about 150):** they
  are inside the picker's own scroll area, which fits the window (polish UT-21 covers the
  experience).
- **overlay, step catalog "Schritt hinzufügen" taller than the window (6):** the list is inside
  the catalog's scroll container (`ui/src/analysis/analysis.css:325-330`), which fits.
- **overlay, settings search "öffnet nichts sichtbar" (64):** a combobox that opens its list only
  after typing; `aria-expanded="false"` on an empty query is correct.
- **overlay, locked language select (10):** the setting is fixed by the run's environment
  (`KALZIT_SETTING_APPEARANCE_DEFAULT_LANGUAGE`); only the ARIA state is a finding (UT-20).

## Not covered

Traces (no Tempo behind the seeded source), AI (off), app plugins, the Grafana import and
mobile-only flows that need taps; the `visual` check (no baselines yet). The next run should add
the kit's `ignore` rules above and these routes.
