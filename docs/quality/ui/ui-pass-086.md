# UI pass for 0.8.6: every screen, menu and dialog

Design pass for 0.8.6, the whole-UI fix-and-polish release (owner decision 2026-11-30: every
screen, hover and button, no new features). An audit only: nothing is fixed here. Each finding is
fixed in the batch named below and then marked fixed (with the commit) or not fixed (with the
reason or the release it moves to). File references are on `902a9308` (`origin/main`).

This pass does not repeat what is already written down and still open: UI-1 to UI-22
(`ui-testkit-interactions-2026-12-01.md`), UT-1 to UT-22 (`ui-testkit-2026-11-30.md`), PANEL-44
to PANEL-47 (`panel-clipping.md`, fixed in #535) and the ultrawide findings
(`docs/quality/ultrawide/`). Where a screen showed one of them again, it is listed under "Known
items seen again" at the end. No earlier 0.8.5 design pass exists (`docs/ui-audit-085` has no
commits of its own).

## How it ran

- Server: `origin/main` at `902a9308`, built once with the devkit (`tools/devkit`,
  `instance-start --no-fixed-clock --ai`, e2e profile, `CARGO_BUILD_JOBS=2`) and run on a random
  free port (never 3000) with the README demo organization "Sunstone Analytics": six people in
  four roles, two teams, the sales SQLite source, five dashboards including the panel gallery,
  and the fake AI provider. Docker was not running, so the Neo4j seed and with it the graph
  canvas were not part of this pass (see "Not covered").
- Screens: 74 addresses (every main screen, every settings section, alerting, reports,
  playlists, library panels, Grafana import, Fragen, help, setup, register and reset pages),
  each in German and English, light and dark, at 360, 1280 and 2560 px (888 screenshots,
  `devkit capture-screens`).
- Interactions: a small Playwright crawler clicked every menu button, popover trigger and
  "…" button on 24 screens (German light 1280, German dark 360 as an editor), screenshot each
  open state and recorded menus that leave the window or scroll sideways. Nothing was saved,
  deleted or applied.
- Code checks: no accent-coloured borders, outlines, glows or left bars for selected states, no
  bare `:focus` and no raw colours outside the token sheets were found in `ui/src/**/*.css`.

Severity: major = blocks or hides content or controls, or breaks an approved board; minor =
visible inconsistency or wrong text; polish = small detail.

| Id | Severity | Screen | Batch | Status |
| --- | --- | --- | --- | --- |
| UIP-1 | major | Shell on phones | A | not fixed; target 0.8.6 |
| UIP-2 | major | Datenquellen list, 1280 | E | not fixed; target 0.8.6 |
| UIP-3 | major | Row menus on phones | B | not fixed; target 0.8.6 |
| UIP-4 | major | Mitglieder on phones | C | not fixed; target 0.8.6 |
| UIP-5 | minor | Start, Audit-Log | C | not fixed; target 0.8.6 |
| UIP-6 | minor | Audit-Log | C | not fixed; target 0.8.6 |
| UIP-7 | minor | Audit-Log filters | C | not fixed; target 0.8.6 |
| UIP-8 | minor | Start figure tiles | B | not fixed; target 0.8.6 |
| UIP-9 | minor | Dashboard time range | D | not fixed; target 0.8.6 |
| UIP-10 | minor | Nutzung chart | E | not fixed; target 0.8.6 |
| UIP-11 | minor | Switches (light) | B | not fixed; target 0.8.6 |
| UIP-12 | polish | Share dialog | D | not fixed; target 0.8.6 |
| UIP-13 | minor | Segmented controls | B | not fixed; target 0.8.6 |
| UIP-14 | minor | Select carets | B | not fixed; target 0.8.6 |
| UIP-15 | minor | List toolbars | C, D, F | not fixed; target 0.8.6 |
| UIP-16 | minor | Teams, Benutzer rows | C | not fixed; target 0.8.6 |
| UIP-17 | polish | Row title links | C | not fixed; target 0.8.6 |
| UIP-18 | minor | Phone list toolbars | E | not fixed; target 0.8.6 |
| UIP-19 | polish | Alerting | E | not fixed; target 0.8.6 |
| UIP-20 | polish | Gespeicherte Auswertungen | F | not fixed; target 0.8.6 |
| UIP-21 | polish | Neuer Bericht | E | not fixed; target 0.8.6 |
| UIP-22 | polish | Datenquelle detail | E | not fixed; target 0.8.6 |
| UIP-23 | polish | Panel editor | D | not fixed; target 0.8.6 |
| UIP-24 | minor | Panel editor header | D | not fixed; target 0.8.6 |
| UIP-25 | polish | Visualization picker | D | not fixed; target 0.8.6 |
| UIP-26 | minor | Dashboard right rail | D | not fixed; target 0.8.6 |
| UIP-27 | polish | Gliederung | D | not fixed; target 0.8.6 |
| UIP-28 | polish | Fragen | E | not fixed; target 0.8.6 |
| UIP-29 | polish | Darstellung und Marke | B | not fixed; target 0.8.6 |
| UIP-30 | polish | Profil und Sprache | B | not fixed; target 0.8.6 |
| UIP-31 | minor | Breadcrumbs on phones | A | not fixed; target 0.8.6 |
| UIP-32 | polish | Account menu | A | not fixed; target 0.8.6 |
| UIP-33 | polish | Dashboard "Mehr" menu | D | not fixed; target 0.8.6 |
| UIP-34 | minor | Help pages | F | not fixed; target 0.8.6 |
| UIP-35 | polish | Step picker | F | not fixed; target 0.8.6 |
| UIP-36 | minor | Explore (CSP) | F | not fixed; target 0.8.6 |
| UIP-37 | polish | Dashboards list | D | not fixed; target 0.8.6 |
| UIP-38 | polish | Tabs on phones | B | not fixed; target 0.8.6 |
| UIP-39 | polish | Rights list ("Warum?") | C | not fixed; target 0.8.6 |

## Findings

### UIP-1 Phones still get the stacked sidebar, not the approved top bar and drawer (major)

- Where: every signed-in page below 48rem, both themes. Shot:
  `ui-pass-086/uip-1-phone-nav-360.png`.
- Problem: `MobileNav.dc.html` (approved and binding since 2026-11-25; "below 48rem the sidebar
  no longer stacks above the page") is not built. At 360 px the organization switcher and an
  icon strip of eleven entries sit above every page; the strip wraps, so Einstellungen stands
  alone on the left of a second row and Verwaltung alone on its right, and an open group adds
  a third row (Explore > "Gespeichert"). The top bar of the page follows below, so the first
  ~210 px of every screen are navigation. There is no drawer, no scrim and no focus trap.
- Proposed fix: build the board as drawn: below 48rem a slim top bar (menu button, Kalzit mark,
  page title, search, account) and the whole sidebar as a drawer from the left with a scrim,
  focus trap and focus return, the organization switcher inside the drawer; reuse the existing
  sidebar component inside the drawer instead of a second navigation. Places:
  `ui/src/shell/AppShell.tsx`, `ui/src/shell/TopBar.tsx`, `ui/src/shell/NavEntry.tsx`, the
  `.shell` rules for `width <= 48rem` in `ui/src/styles/components.css`. This is the one item of
  the pass that is larger than a fix: the orchestrator decides whether it stays in 0.8.6 (the
  board is approved, so it is not a new feature) or moves.

### UIP-2 Datenquellen: the table is wider than its card at 1280 (major)

- Where: `/data-sources`, 1280 px with the full sidebar, both themes and languages. Shot:
  `ui-pass-086/uip-2-datasources-cut-1280.png`. With the sidebar folded to the rail it fits.
- Problem: the row ends in a "›" link and a "…" button; the "…" stands on the card's right edge,
  the card's right border and corners are cut and the list scrolls sideways by a few pixels.
  The Name column keeps room for the full file path, the Art column keeps both badges in one row.
- Proposed fix: fixed table layout with fractions (`table-layout: fixed`), Name and path cut
  with `CutText` (title shows the full path), the badges of Art below the kind, and drop the
  separate "›" column (the row title is the link; "Bearbeiten" is in the "…" menu). Places:
  `ui/src/features/datasources/DataSourcesPage.tsx`, `ui/src/features/datasources/datasources.css`.
  Test: e2e at 1280 and 1024 with the full sidebar: the table's `scrollWidth` equals its
  `clientWidth`.

### UIP-3 Row menus on phones are squeezed to two items (major)

- Where: `/data-sources` at 360 (dark shown), the row's "…" menu; the same placement code serves
  every kit `Menu`. Shot: `ui-pass-086/uip-3-row-menu-360-dark.png`.
- Problem: the trigger sits low in the window; the menu opens upward but only about 70 px tall,
  shows "In Explore öffnen" and "Verbindung testen" and hides the other five items (Bearbeiten,
  Als Standard festlegen, Teilen…, Duplizieren, In den Papierkorb) behind an inner scroll; it
  also covers the row it belongs to and starts 8 px from the window edge.
- Proposed fix: in `ui/src/components/menuPlacement.ts` open to the side with more room, and
  when neither side fits the whole menu, scroll the page so the trigger moves up (or cap the menu
  at the larger side's height, never below five items); keep the menu at least `--space-4` from
  the window edge. Add a case to `menuPlacement.test.ts` with the trigger 60 px above the bottom
  of a 360 x 900 window.

### UIP-4 Mitglieder on phones: a sideways table with the role cut (major)

- Where: `/admin/members` at 360, both themes. Shot: `ui-pass-086/uip-4-members-360.png`.
- Problem: the table keeps its desktop columns. Person and the role select fill the window, the
  select is cut at the right edge, Team, Anmeldung, Zweiter Faktor, Zuletzt aktiv and the "…"
  menu are off-screen with no hint that the table scrolls.
- Proposed fix: below 48rem render each person as a stacked row with label and value pairs, as
  the data source list already does on phones (`ui/src/components/stackTable.ts`): name and
  address, then the role select at full width, then team, sign-in, second factor and last
  active, the "…" in the row's head. Place: `ui/src/features/admin/org/MembersPage.tsx`. Check
  the other admin tables with more than three columns (teams' members, service accounts,
  shares, users) in the same batch.

### UIP-5 Raw audit action shown: "datasource.ai_access_changed" (minor)

- Where: Start > Zuletzt geändert ("Maria Keller: datasource.ai_access_changed") and
  Verwaltung > Audit-Log, German and English. Shot: `ui-pass-086/uip-5-audit-raw-1280.png`.
- Problem: the server writes `datasource.ai_access_changed`
  (`server/src/datasources/detail.rs:250`, `server/src/routes/ai.rs:1222`), but neither
  `admin.auditAction.*` nor `shell.start.changeOf.*` has a text for it, so the key is shown.
- Proposed fix: add `admin.auditAction.datasource.ai_access_changed` ("KI-Zugriff einer
  Datenquelle geändert" / "Changed AI access of a data source") and
  `shell.start.changeOf.datasource.ai_access_changed` ("{actor} hat den KI-Zugriff der
  Datenquelle „{target}“ geändert" / "{actor} changed AI access of the data source
  “{target}”"). Add a unit test next to `ui/src/features/admin/catalog.ts` that collects the
  audit action names the server writes (a list exported for the test, or a scan of
  `server/src` for `action: "…"`) and fails for any action without both texts.

### UIP-6 Audit-Log details are raw ids and JSON fields (minor)

- Where: `/admin/audit` and `/admin/server/audit`, right column. Shot as UIP-5.
- Problem: details read "dashboard 01a24f53-3885-… folderId: null · version: 1", "kind: sqlite
  · secrets: · settings: path", "role: member · teamId: 01a24f53-… · userId: 01a24f53-…": ids
  instead of names, `null` values, and empty values after a colon. A beginner cannot read what
  happened.
- Proposed fix: in `ui/src/features/admin/components/AuditLog.tsx` show the target's current
  name where it still exists (dashboard title, team, person, data source), leave out null and
  empty fields, write lists of changed keys as words ("Einstellungen: Pfad"), and keep the ids
  behind a "Details" disclosure in a monospace line cut with `CutText`.

### UIP-7 Audit-Log date filters are the browser's date inputs (minor)

- Where: `/admin/audit` "Von" and "Bis" (and the server audit page).
- Problem: the only native `<input type="date">` fields in the app: "dd.mm.yyyy" placeholder,
  the browser's calendar icon and popup, which differ per browser and ignore the theme (the
  icon stays dark in dark mode).
- Proposed fix: use the kit `Field` with the absolute time input of the time range popover
  (`ui/src/features/dashboards/RangePopover.tsx`, "Von"/"Bis" with the calendar button), or one
  small shared date field built from it; same format as the person's regional format.
  Places: `ui/src/features/admin/components/AuditLog.tsx`,
  `ui/src/features/admin/server/ServerAuditPage.tsx`.

### UIP-8 Start: the fourth figure tile cuts its label (minor)

- Where: Start at 1280 in German: "Änderungen, 7…"; English fits. The same component cuts the
  Nutzung tiles (UI-6, still open).
- Problem: the label is one line with an ellipsis, while the picture column of the tile takes
  about 40 % of the tile at this width.
- Proposed fix: in `ui/src/components/FigureTile.tsx` / `figureTile.css` let the label wrap to
  two lines (`line-clamp: 2`, full text as title), and give the picture column a fixed width
  (`6rem`) instead of a share of the tile; fixes UI-6 in the same change.

### UIP-9 Dashboard time range popover opens far left of its button (minor)

- Where: dashboard toolbar, "Letzte 6 Stunden", 1280 and wider. Shot:
  `ui-pass-086/uip-9-time-popover-1280.png`.
- Problem: the button sits in the middle of the toolbar (x 450 to 760), the popover starts at
  the left edge of the content (x 17 with the sidebar folded), 400 px left of its button, and
  covers the sidebar rail. The UT-1 fix (no clipping on the left) overshot.
- Proposed fix: place the popover with the kit's `menuPlacement`: align its right edge with the
  button's right edge, move it left only as far as needed to stay inside the content area,
  never over the sidebar. Place: `ui/src/features/dashboards/RangePopover.tsx`. Re-check UT-1 at
  1024 and UT-21 at 360 after the change.

### UIP-10 Nutzung: two series in nearly the same blue (minor)

- Where: Verwaltung > Nutzung, chart "Trend". Shot: `ui-pass-086/uip-10-usage-colors-1280.png`.
- Problem: "Aufrufe von Dashboards" and "Abfragen an Datenquellen" are drawn in two close blues;
  in the legend and where the lines meet they cannot be told apart.
- Proposed fix: take the series colours from the chart palette tokens in order (the same
  categorical palette the panels use) instead of fixed colours per series; errors keep the
  error colour. Place: `ui/src/features/usage/UsagePage.tsx`.

### UIP-11 Switches in the light theme: "on" is a dark knob on a grey track (minor)

- Where: share dialog (Zeitraum mitgeben, Variablen mitgeben), settings switches; light theme.
  Shot: `ui-pass-086/uip-11-share-switch-1280.png`. The dark theme reads well (light knob).
- Problem: "on" is a black knob on a mid-grey track, "off" a black knob on a light track; on and
  off differ by position and a small change of grey only.
- Proposed fix: change the one switch look (`.settings-switch` in
  `ui/src/styles/components.css`, used by settings and `ui/src/features/sharing/ShareDialog.tsx`):
  on = track `--text` with a `--surface` knob, off = track `--surface-sunken` with a hairline and
  a `--text-muted` knob, in both themes. Wrap it as a kit `Switch` (role `switch`; the guard in
  `ui/src/components/Checkbox.tsx` already knows it) so screens stop writing the class by hand.

### UIP-12 Share dialog ends with an empty separator (polish)

- Where: dashboard > Teilen, all three tabs, all widths. Shot as UIP-11.
- Problem: after the lock note a rule is drawn and nothing follows; the dialog looks cut off.
- Proposed fix: drop the trailing separator (the dialog has no footer; the X in the title is its
  one Close). Place: `ui/src/features/sharing/` (share dialog and `sharing.css`).

### UIP-13 Segmented controls wrap into a grid with an empty cell (minor)

- Where: Darstellung und Marke and Profil und Sprache at 360 ("Hell | Dunkel / System | Hoher
  Kontrast", "Hell | Papier / Kalzit | (empty)"). Shot: `ui-pass-086/uip-13-segmented-360.png`.
- Problem: the control wraps like text, so the second row ends in a filled empty cell. There are
  about ten separate segmented controls in the code (`auth.css`, `admin.css`, `sso.css`,
  `analyses.css`, `toolbar.css`, `datasources.css`, `patterns.css`, `plugins.css`,
  `settings.css`, `sharing.css`), each with its own wrapping.
- Proposed fix: one kit `SegmentedControl` (a `radiogroup` with the look of today's settings
  control) in `ui/src/components/`, which below its natural width becomes a full-width vertical
  list instead of wrapping; migrate the settings rows in this batch and the others in the batch
  that owns their screen, with a `kitBaseline.json` entry.

### UIP-14 Two caret icons for things that open a list (minor)

- Where: everywhere. Native selects (Region, Status, Sortieren, Rolle, Team hinzufügen…) show a
  filled triangle; menu buttons (Importieren, Tags, Sortieren: Zuletzt geändert, the time range,
  "+") show the chevron.
- Proposed fix: the chevron of the icon set for both, drawn by `ui/src/components/select.css` /
  `field.css` for `NativeSelect`.

### UIP-15 Every list sorts and filters with a different control (minor)

- Where and what: Dashboards: "Sortieren: Zuletzt geändert" menu button; Datenquellen: select
  with the inner label "Sortieren | Name A–Z" (as `DataSources.dc.html`); Gespeicherte
  Auswertungen: a loose label and a select that wraps onto its own row; Benutzer: four labelled
  fields stacked in two rows; Mitglieder: "Zeigen" label above a 16rem select.
- Proposed fix: the Datenquellen pattern for all of them: one toolbar row with the search field
  first, then selects with an inner label, wrapping as a whole on narrow screens. Places: Batch
  C `ui/src/features/admin/server/UsersPage.tsx`, `ui/src/features/admin/org/MembersPage.tsx`;
  Batch D the dashboards list (`ui/src/features/dashboards/`); Batch F
  `ui/src/features/analyses/AnalysesPage.tsx`. Extract the toolbar into the kit in the first
  batch that lands; the others use it.

### UIP-16 Teams and Benutzer put every action on every row (minor)

- Where: `/admin/teams` (a "Löschen…" button on each row), `/admin/server/users` (each row:
  checkboxes "Server-Admin" and "Gesperrt", buttons "Umbenennen…", "Passwort setzen…", "Letzte
  Anmeldungen"). Shot: `ui-pass-086/uip-16-users-rows-1280.png`.
- Problem: Mitglieder, Datenquellen and Rollen keep row actions in one "…" menu
  (`Access084.dc.html`); these two pages repeat buttons on every row, and the two checkboxes
  change a person's rights with one click and no confirmation, right next to the row title.
- Proposed fix: kit `Row` with title link, meta line and one "…" `Menu` (Teams: Löschen…;
  Benutzer: Umbenennen…, Passwort setzen…, Letzte Anmeldungen, Sperren…, separator, Löschen…).
  "Server-Admin" and "Gesperrt" move to the person's page (`UserPage.tsx`), where they already
  are, or into the menu with a confirmation. Places: `ui/src/features/admin/org/TeamsPage.tsx`,
  `ui/src/features/admin/server/UsersPage.tsx`.

### UIP-17 Row titles are styled three ways (polish)

- Where: Rollen and Teams: black, always underlined; Benutzer: accent colour, underlined;
  Mitglieder, Dashboards, Datenquellen: plain, underline on hover.
- Proposed fix: the plain style for every row title (text colour, weight 500, underline on hover
  and `:focus-visible`), as the kit `Row` title. Places: `RolesPage.tsx`, `TeamsPage.tsx`,
  `UsersPage.tsx` (same batch as UIP-16).

### UIP-18 Phone toolbars of lists: fields of different widths, buttons on loose rows (minor)

- Where: Datenquellen at 360 (both themes): the header's "Papierkorb" and "Datenquelle
  hinzufügen" on two rows, "Status" narrower than "Sortieren", neither full width, "Alle
  testen" alone on a row at the right.
- Proposed fix: below 48rem every toolbar field takes the full width, the test button joins the
  last row; page header actions stay in one row with the primary last (the page header rule in
  `ui/src/components/Page.tsx`). Places: `ui/src/features/datasources/DataSourcesPage.tsx`,
  `datasources.css` (same batch as UIP-2).

### UIP-19 Alerting: "Stummschaltung" and two primary buttons (polish)

- Where: `/alerting`, empty state.
- Problem: the header button reads "Stummschaltung" while the tab reads "Stummschaltungen" and
  the button creates one; the empty state repeats the header's primary "Neue Regel" as a second
  primary button on the same screen. The same doubling on Gespeicherte Auswertungen ("Neue
  Abfrage in Explore" and "Explore öffnen").
- Proposed fix: `alerting.silences.add` = "Neue Stummschaltung" / "New silence"; the empty
  state's action as secondary (`EmptyState` with a secondary action) wherever the page header
  already has the primary. Places: `ui/src/features/alerting/RulesPage.tsx`,
  `ui/src/components/EmptyState.tsx` (callers stay as they are).

### UIP-20 "Noch keine Auswertungen in Alle Auswertungen" (polish)

- Where: Explore > Gespeichert, empty, folder "Alle Auswertungen".
- Proposed fix: a separate text for the "all" place: "Noch keine gespeicherten Auswertungen" /
  "No saved analyses yet" (`analyses.empty.titleAll`), `{place}` only for real folders. Place:
  `ui/src/features/analyses/AnalysesPage.tsx`.

### UIP-21 Neuer Bericht: the mail notice names two places (polish)

- Where: `/reports/new` without a mail server: "(Einstellungen > E-Mail)" and the link "Zur
  Verwaltung".
- Proposed fix: link text "E-Mail einrichten" / "Set up mail", target `/settings/email`, and the
  sentence without the path in brackets. Place: `ui/src/features/reports/shared.tsx`,
  `reports.noMail.*`.

### UIP-22 Datenquelle: "Testen" and "Verbindung testen" for one action (polish)

- Where: data source page: header button "Testen", form footer "Verbindung testen", and the
  status note quotes "Verbindung testen". The access card says "Geteilt mit 0 Teams".
- Proposed fix: one label, "Verbindung testen", in the header too; the card heading "Teams" with
  the count as a quiet badge and "Mit keinem Team geteilt." as its empty text. Places:
  `ui/src/features/datasources/DataSourceEdit.tsx`, `TeamAccess.tsx`,
  `datasources.access.teams*`.

### UIP-23 Panel editor: "Intervall: 21600ms" (polish)

- Where: panel editor > Abfragen > Abfrage-Optionen summary.
- Proposed fix: format the interval with the shared duration formatter ("21,6 s" / "21.6 s"),
  as the other durations in the UI. Place: `ui/src/features/dashboards/QueryOptions.tsx`.

### UIP-24 Panel editor: header actions on a second row at the left (minor)

- Where: `/dashboards/…/panels/…` at 1280 and 1440. Shot: `ui-pass-086/uip-24-panel-editor-1280.png`.
- Problem: `PanelEditor.dc.html` draws one header row: "Zum Dashboard", the title, the time
  range, then Verwerfen, Übernehmen and Dashboard speichern at the end. Today the actions form a
  second row on the left under "Zurück zum Dashboard", and the time range stands alone on the
  right of the first row; the variable bar makes a third row.
- Proposed fix: follow the board: title row with the actions at the end (Verwerfen as ghost,
  Übernehmen secondary, Dashboard speichern… primary), the time range before them; wrap as one
  group below 64rem. Place: the panel editor page in `ui/src/features/dashboards/` and its CSS.

### UIP-25 Visualization picker cuts every description (polish)

- Where: panel editor > Optionen > Visualisierung: "Ein Wert auf einer Skala zwischen…", "Anteile
  an einem Ganzen als…". Same pattern as UI-7 for the data source kinds.
- Proposed fix: two lines (`line-clamp: 2`) plus the full text as title via
  `useEllipsisTitle`; fix it together with UI-7 if one batch takes both.

### UIP-26 Dashboard right rail: "turned on" and "open" look the same (minor)

- Where: dashboard right rail: Gliederung (opens a panel), Variablen and Anmerkungen (toggles).
- Problem: the two toggles are tinted all the time (they are on), with the same tint the
  Gliederung button gets while its panel is open; with the outline open, three buttons are
  tinted and nothing tells which one opened the panel.
- Proposed fix: keep the tint for "panel open" only; show "on" of a toggle by the icon in full
  text colour with `aria-pressed` and a small neutral dot under the icon (no accent, no border),
  and say on or off in the tooltip. Place: the right rail in `ui/src/features/dashboards/`.

### UIP-27 Gliederung: "0 Zeilen, 4 Panels" (polish)

- Proposed fix: leave out the row count when it is zero ("4 Panels"). Place: the outline in
  `ui/src/features/dashboards/`.

### UIP-28 Fragen: the allowed source looks unchecked (polish)

- Where: `/ask`, panel "Kontext und Steuerung" > Erlaubte Quellen "1 von 1": the one source has
  an empty checkbox while the composer shows it as chosen.
- Proposed fix: the checkbox mirrors the composer's chosen sources (checked here), and changes
  in either place update the other. Place: `ui/src/features/ai/chat/AskPage.tsx`.

### UIP-29 Darstellung und Marke: accent swatches at the right, a pill button (polish)

- Where: `/settings/appearance` > Akzentfarbe at 1280 (where the controls stand below their
  label; at 2560 they stand beside it and the row is fine).
- Problem: in the stacked layout every other control of the form starts at the left; the
  swatches stand at the right edge with "Eigene…" wrapped below them, and "Eigene…" is a pill
  (full radius), unlike every other button.
- Proposed fix: in the stacked layout align the swatches at the start like the other controls;
  "Eigene…" as kit `Button` secondary small. Places: `ui/src/features/settings/rows.tsx`,
  `settings.css`.

### UIP-30 Profil und Sprache: the third theme card stands alone (polish)

- Where: `/settings/profile` > Darstellung, light variants (Hell, Papier, Kalzit) at 1280: two
  cards in the first row, Kalzit alone below. "Helle Variante gilt immer" reads oddly.
- Proposed fix: three columns from 40rem (one on phones); label "Helle Variante" with the note
  "Gilt bei „Hell“ und bei „System“ auf hellen Geräten." as in Darstellung und Marke. Places:
  the profile section in `ui/src/features/settings/` and `settings.css`.

### UIP-31 Breadcrumbs on phones cut both parts (minor)

- Where: every page at 360: "Dashbo… / Sales by re…", "Einstellun… / Darstellung und…".
- Proposed fix: below 48rem show the current page title only (the `MobileNav.dc.html` top bar
  shows the page title), with the parent as a back link where there is one. Place:
  `ui/src/components/Breadcrumbs.tsx`; lands with or after UIP-1.

### UIP-32 Account menu: one item with an icon (polish)

- Where: sidebar account menu: "Abmelden" has an icon, "Dein Konto" and "Abmelden und diesen
  Browser vergessen" have none.
- Proposed fix: icons for all three items of the last group, or none; the kit `MenuItem` icon
  slot keeps the text aligned either way. Place: `ui/src/shell/UserMenu.tsx`.

### UIP-33 Dashboard "Mehr" menu: two items with the same icon (polish)

- Where: dashboard "…": "Zugriff…" and "Team und Sichtbarkeit" both show the people icon.
- Proposed fix: a lock or key icon for "Zugriff…". Place: the dashboard toolbar menu in
  `ui/src/features/dashboards/`.

### UIP-34 Help pages: list items lose their second paragraph (minor)

- Where: `/help/getting-started` (Erste Schritte > Einrichtung) and the same handbook article.
  Shot: `ui-pass-086/uip-34-help-lists-1280.png`.
- Problem: in the list "Datei", "Windows" and "Linux" the paths and commands that belong to an
  item fall out of the list and stand as unindented paragraphs; the bullets end after the
  first line.
- Proposed fix: the handbook's Markdown renderer (`ui/src/handbook/markdown.ts`) keeps indented
  continuation lines and code inside the list item; add a case to `markdown.test.ts`. If the
  source text is not indented, indent it in the guide.

### UIP-35 Step picker: "neu" on most steps, an unlabelled key chip (polish)

- Where: Explore > Schritt hinzufügen: 10 of 17 steps carry "neu"; the footer shows a lone
  "Eingabe" key chip.
- Proposed fix: drop the "neu" badges for steps that shipped in 0.8.4 or earlier; write the
  footer as "Eingabe fügt hinzu" with the key chip. Place:
  `ui/src/analysis/StepCatalog.tsx`.

### UIP-36 Explore: an inline style blocked by the content security policy (minor)

- Where: `/explore` at 360, dark, after opening the step picker or the AI draft. Console:
  "Applying inline style violates the following Content Security Policy directive
  'style-src 'self''", hash `sha256-6YE/syxPQAN7SXseO8mo/NY7EBTP+YCHBYjf+v6Wik=`.
- Problem: some element sets a `style` attribute by markup; the browser drops it, so whatever
  that style positions or sizes is lost.
- Proposed fix: find the element (the hash is of the style text; `editor-csp.spec.ts` shows how
  the e2e test catches it) and set the value through CSSOM (`element.style.setProperty`) or a
  class, as the rest of the UI does; add the state to `editor-csp.spec.ts`.

### UIP-37 Dashboards list: "Zuletzt geöffnet" twice and a loose heading (polish)

- Where: `/dashboards`: "Zuletzt geöffnet" is a nav entry on the left and a strip of cards
  above the list; the heading "Alle Dashboards" stands 40 px above its toolbar and not level
  with the first nav entry.
- Proposed fix: show the strip only on "Alle Dashboards" when it has entries, as today, but
  drop the nav entry or the strip (recommended: keep the nav entry, drop the strip, as the list
  sorts by "Zuletzt geöffnet" there); align the heading with the nav's first entry and use
  `--space-4` to the toolbar. Place: the dashboards list in `ui/src/features/dashboards/`.

### UIP-38 Tabs wrap onto two lines on phones (polish)

- Where: share dialog at 360 ("Link in der Organisation | Öffentlicher Link" / "Snapshot"),
  other kit `Tabs` with long labels.
- Proposed fix: kit `Tabs` scroll sideways in one row on narrow screens (with keyboard access,
  see UI-11) instead of wrapping. Place: `ui/src/components/Tabs.tsx`.

### UIP-39 Rights list: forty "Warum?" buttons out of line (polish)

- Where: `/settings/profile` > Deine Rechte (and the person page), every width; at 360 each
  right is a mono name, a sentence and a bold underlined "Warum?" indented 8 px further than the
  text above.
- Proposed fix: kit `Row` per right with the plain-language name as title, the key as quiet
  mono meta, and "Warum?" as a small ghost button at the row's end, aligned with the row.
  Place: `ui/src/features/admin/access/WhyCanI.tsx` and its list.

## Implementation batches

Each batch touches its own files, so batches can run in parallel. i18n catalog changes are
per-namespace files; where two batches touch the same catalog, the second merges `origin/main`
first. UIP-1 is the large item; it gets a builder of its own.

| Batch | Findings | Files (main) |
| --- | --- | --- |
| A Shell on phones | UIP-1, UIP-31, UIP-32 | `ui/src/shell/*`, `ui/src/components/Breadcrumbs.tsx`, shell rules in `ui/src/styles/components.css` |
| B Kit components and settings | UIP-3, UIP-8, UIP-11, UIP-13, UIP-14, UIP-29, UIP-30, UIP-38 (and UI-6) | `ui/src/components/{menuPlacement.ts,FigureTile.tsx,figureTile.css,select.css,field.css,Tabs.tsx}`, new `SegmentedControl` and `Switch`, `ui/src/features/settings/*` |
| C Verwaltung lists | UIP-4, UIP-5, UIP-6, UIP-7, UIP-15 (Users, Members), UIP-16, UIP-17, UIP-39 | `ui/src/features/admin/**`, `i18n/*/admin.json`, `i18n/*/shell.json` (start texts) |
| D Dashboards and panel editor | UIP-9, UIP-12, UIP-15 (dashboards list), UIP-23, UIP-24, UIP-25, UIP-26, UIP-27, UIP-33, UIP-37 | `ui/src/features/dashboards/**`, `ui/src/features/sharing/**` |
| E Sources, alerting, reports, usage, Fragen | UIP-2, UIP-10, UIP-18, UIP-19, UIP-21, UIP-22, UIP-28 | `ui/src/features/{datasources,alerting,reports,usage,ai/chat}/**`, `ui/src/components/EmptyState.tsx` |
| F Explore, analyses, handbook | UIP-15 (analyses), UIP-20, UIP-34, UIP-35, UIP-36 | `ui/src/features/analyses/**`, `ui/src/analysis/**`, `ui/src/handbook/**` |

Order: B before the parts of C, D and F that adopt the new `SegmentedControl` and `Switch` (they
can land first with today's controls and migrate after B). UIP-31 after or with UIP-1. Each
batch adds a release note fragment under "## Fixed" and keeps the README screenshots current
where a shown screen changes.

## Known items seen again

| Item | Seen in this pass | Status |
| --- | --- | --- |
| UI-6 Nutzung tiles cut labels | Nutzung at 1280, both languages | open; fixed with UIP-8 |
| UI-7 Data source kinds cut descriptions | Datenquelle hinzufügen at 1280 | open |
| UI-19 Dashboard edit toolbar on phones: "…" alone | dashboard view at 360 (refresh and share icons on one row, "…" after them) | open |
| UT-1 / UT-21 time picker | not clipped any more; now opens away from its button (UIP-9) | fixed in af42fa50; see UIP-9 |
| UW-M3 lists stop at the content width | Start, Dashboards, Mitglieder, Alerting at 2560 still span the window | open |
| UW-M4 reading-width pages centred | settings and data source page at 2560 still hug the left | open |
| UW-S1 Start stretches at large widths | Start at 2560: tiles 550 px wide, rows 2 200 px | open |
| UW-M2 kind descriptions cut while the form half is empty | Datenquelle hinzufügen at 1280 | open |

## Not covered

- Graph canvas, explorations and the graph source (no Docker for the Neo4j seed on this run);
  the next pass with `instance-start --graph` covers them, together with traces and logs
  (no Tempo or Loki source in the demo seed).
- Kiosk and TV mode, playlists in play, public links and snapshots as a visitor, the setup
  wizard past its first step, the contrast theme and forced colours.
- Hover states were checked on the crawled triggers only (each was hovered before its click);
  focus rings were checked in code (`:focus-visible` only) and on the auto-focused fields seen
  in the shots, not by a keyboard walk.
