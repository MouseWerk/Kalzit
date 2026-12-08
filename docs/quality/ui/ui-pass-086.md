# UI pass for 0.8.6: every screen, menu and dialog

Design pass for 0.8.6, the whole-UI fix-and-polish release (owner decision 2026-11-30: every
screen, hover and button, no new features). An audit only: nothing is fixed here. Each finding is
fixed in the batch named below and then marked fixed (with the commit) or not fixed (with the
reason or the release it moves to). The screens were taken on `902a9308`; findings and file
references were re-checked on `176f0a75` (`origin/main` after #533 and #527): the dashboard right
rail and the outline are gone since #533, so UIP-26 and UIP-27 are dropped, and UIP-9 is dropped
(see each).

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
| UIP-1 | major | Shell on phones | A | fixed in #552 (7e43257be, 460b9362f, 7e7621d92, f78427708) |
| UIP-2 | major | Datenquellen list, 1280 | E | fixed in #547 |
| UIP-3 | major | Row menus on phones | K | fixed in #540 (aa19f3713); the 70 px squeeze itself did not reproduce on 176f0a75 |
| UIP-4 | major | Mitglieder on phones | C (after #518) | fixed in #545 (713c4db8c, a54215839) |
| UIP-5 | minor | Start, Audit-Log | C | fixed in #545 (713c4db8c); 15 more unnamed actions found and named |
| UIP-6 | minor | Audit-Log | C | fixed in #545 (713c4db8c, a54215839) |
| UIP-7 | minor | Audit-Log filters | C | fixed in #545 (713c4db8c); the token expiry date too |
| UIP-8 | minor | Start figure tiles | K | fixed in #540 (aa19f3713) |
| UIP-9 | - | Dashboard time range | - | dropped: placement as designed (#533) |
| UIP-10 | minor | Nutzung chart | E | fixed in #547 |
| UIP-11 | minor | Switches (light) | K | look and `Switch` fixed in #540 (aa19f3713); settings and plugins fixed in #543 (137b99304); D's callers fixed in #553 (8a5aac138, 8153b330b) |
| UIP-12 | polish | Share dialog | D | fixed in #553 (8a5aac138) |
| UIP-13 | minor | Segmented controls | K (component), B, C, D, E, F (their screens) | component fixed in #540 (aa19f3713, f1fac0bd0); settings, plugins, sign-in and graph patterns fixed in #543 (137b99304); C (`admin.css`, `sso.css`) fixed in #545 (713c4db8c); F fixed in #544 (5fc9974d4, 622295a3d); E (`datasources.css`, alerting) fixed in #547; D fixed in #553 (8a5aac138) |
| UIP-14 | minor | Select carets | K | fixed in #540 (aa19f3713) |
| UIP-15 | minor | List toolbars | K (component), C, D, F (their lists) | component fixed in #540 (aa19f3713); Benutzer fixed in #545 (713c4db8c); F fixed in #544 (622295a3d, 1d323f9ed); D fixed in #553 (8a5aac138, dbcaebbfa) |
| UIP-16 | minor | Teams, Benutzer rows | C | fixed in #545 (713c4db8c); Rollen too |
| UIP-17 | polish | Row title links | C | fixed in #545 (713c4db8c) |
| UIP-18 | minor | Phone list toolbars | E | fixed in #547 |
| UIP-19 | polish | Alerting | K (EmptyState), E | `EmptyState` action fixed in #540 (aa19f3713); F fixed in #544 (622295a3d); Alerting fixed in #547 |
| UIP-20 | polish | Gespeicherte Auswertungen | F | fixed in #544 (622295a3d) |
| UIP-21 | polish | Neuer Bericht | E | fixed in #547 |
| UIP-22 | polish | Datenquelle detail | E | fixed in #547 |
| UIP-23 | polish | Panel editor | D | fixed in #553 (8a5aac138) |
| UIP-24 | minor | Panel editor header | D | fixed in #553 (8a5aac138, dbcaebbfa) |
| UIP-25 | polish | Visualization picker | D | fixed in #553 (8a5aac138, 8153b330b): whole descriptions, a row per type in a narrow options pane |
| UIP-26 | - | Dashboard right rail | - | dropped: rail removed in #533 (534a487f) |
| UIP-27 | - | Gliederung | - | dropped: outline removed in #533 (534a487f) |
| UIP-28 | polish | Fragen | E | fixed in #547 |
| UIP-29 | polish | Darstellung und Marke | B | fixed in #543 (137b99304) |
| UIP-30 | polish | Profil und Sprache | B | fixed in #543 (137b99304, 0c7fad2c9); the screen lives in `ui/src/preferences/` |
| UIP-31 | minor | Breadcrumbs on phones | A | fixed in #552 (7e43257be, 460b9362f, 7e7621d92, f78427708) |
| UIP-32 | polish | Account menu | A | fixed in #552 (7e43257be, 460b9362f, 7e7621d92, f78427708) |
| UIP-33 | polish | Dashboard "Mehr" menu | D | fixed in #553 (8a5aac138) |
| UIP-34 | minor | Help pages | F | fixed in #544 (a1dbaebf5); the help route used the text-panel renderer, not the handbook's |
| UIP-35 | polish | Step picker | F | fixed in #544 (5fc9974d4) |
| UIP-36 | minor | Explore (CSP) | F | fixed in #544 (2a3ee53ff); CodeMirror's style element, see the finding |
| UIP-37 | polish | Dashboards list | D | fixed in #553 (8a5aac138, dbcaebbfa, 963a31834): strip dropped, nav entry kept |
| UIP-38 | polish | Tabs on phones | K | fixed in #540 (aa19f3713, f1fac0bd0, d9cfa5fbe) |
| UIP-39 | polish | Rights list ("Warum?") | C | fixed in #545 (713c4db8c) |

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
- Fixed in #552, built as drawn with one deviation from the board: after a link in the drawer,
  the focus goes to the new page's main area (`#main`), not to its heading. While the new page
  loads, the old page's heading may still stand there and be replaced, and the focus would be
  lost with it; `#main` stays, and a screen reader reads the new page's heading first in it.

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
- Status: fixed in #547. Fixed table layout with column widths, name and path cut with `CutText`, the badges below the kind; with the side panel open the columns keep a least width and the frame scrolls. The "›" button stays: it is the keyboard way into the side panel (rows open it by click only). e2e: `ui-pass-sources.spec.ts` at 1280 and 1024.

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
- Overlap: PR #518 rewrites `MembersPage.tsx` (filter into the card header). Start this finding
  after #518 has merged and apply it to the new page; re-check at 360 first, #518 may change
  the phone layout.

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

### UIP-9 Dashboard time range popover (dropped)

- Seen: on `902a9308` the 700 px wide popover opened with its right edge on the button's right
  edge and so reached the left edge of the window at 1280, over the folded sidebar rail. Shot:
  `ui-pass-086/uip-9-time-popover-1280.png`.
- Why dropped: that is the intended placement (right edge on the button, moved only to stay in
  the window), now in `ui/src/features/dashboards/popoverPlacement.ts` (#533, 534a487f); the
  popover is not cut and stays tied to its button. Covering the folded rail while open is
  accepted; no change.

### UIP-10 Nutzung: two series in nearly the same blue (minor)

- Where: Verwaltung > Nutzung, chart "Trend". Shot: `ui-pass-086/uip-10-usage-colors-1280.png`.
- Problem: "Aufrufe von Dashboards" and "Abfragen an Datenquellen" are drawn in two close blues;
  in the legend and where the lines meet they cannot be told apart.
- Proposed fix: take the series colours from the chart palette tokens in order (the same
  categorical palette the panels use) instead of fixed colours per series; errors keep the
  error colour. Place: `ui/src/features/usage/UsagePage.tsx`.
- Status: fixed in #547. Per-series overrides: views `chart-1`, panel runs `chart-2`, queries `chart-5`, errors `critical`. The palette in order gave `chart-1` and `chart-3`, two blues.

### UIP-11 Switches in the light theme: "on" is a dark knob on a grey track (minor)

- Where: share dialog (Zeitraum mitgeben, Variablen mitgeben), settings switches; light theme.
  Shot: `ui-pass-086/uip-11-share-switch-1280.png`. The dark theme reads well (light knob).
- Problem: "on" is a black knob on a mid-grey track, "off" a black knob on a light track; on and
  off differ by position and a small change of grey only.
- Proposed fix: change the one switch look (`.settings-switch` in
  `ui/src/styles/components.css`, used by settings and `ui/src/features/sharing/ShareDialog.tsx`):
  on = track `--text` with a `--surface` knob, off = track `--surface-sunken` with a hairline and
  a `--text-muted` knob, in both themes. Batch K moves the rules into a kit sheet
  `ui/src/components/switch.css` and adds a kit `Switch` (role `switch`; the guard in
  `ui/src/components/Checkbox.tsx` already knows it). The look changes for every caller at once;
  callers move from the hand-written class to `Switch` in the batch that owns their screen
  (`ShareDialog.tsx` in D, settings in B).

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
  list instead of wrapping (batch K, component only, with a `kitBaseline.json` entry). Each
  screen batch then moves its own controls to it and deletes its local rules: B `settings.css`,
  `plugins.css`, `auth.css`, `patterns.css`; C `admin.css`, `sso.css`; D `toolbar.css`,
  `sharing.css`; E `datasources.css`; F `analyses.css`.
- Status (E): fixed in #547. Datenquellen kind groups and the connection string mode, and alerting's `Segmented` (shared.tsx), now use `SegmentedControl` in a cell of their own; `.ds-segmented` and the `.ds-groups` well are gone. Reports keep `alert-seg`: its options carry a title on disabled parts, which the kit control has no place for yet.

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
  first, then selects with an inner label, wrapping as a whole on narrow screens. Batch K adds
  it as a kit `ListToolbar` (and the labelled select it holds) in `ui/src/components/`, taken
  from `DataSourcesPage.tsx`'s toolbar without changing that page. Then: C
  `ui/src/features/admin/server/UsersPage.tsx`; D the dashboards list
  (`ui/src/features/dashboards/`); F `ui/src/features/analyses/AnalysesPage.tsx`. Mitglieder is
  left out: PR #518 moves its filter into the card header, which settles it there.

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
- Status: fixed in #547. The toolbar is the kit `ListToolbar`; below 48rem every field and "Alle testen" take the whole width; the page actions stay in one row (the trash link keeps only its icon below 30rem).

### UIP-19 Alerting: "Stummschaltung" and two primary buttons (polish)

- Where: `/alerting`, empty state.
- Problem: the header button reads "Stummschaltung" while the tab reads "Stummschaltungen" and
  the button creates one; the empty state repeats the header's primary "Neue Regel" as a second
  primary button on the same screen. The same doubling on Gespeicherte Auswertungen ("Neue
  Abfrage in Explore" and "Explore öffnen").
- Proposed fix: `alerting.silences.add` = "Neue Stummschaltung" / "New silence"; the empty
  state's action as secondary (`EmptyState` with a secondary action) wherever the page header
  already has the primary. Batch K gives `ui/src/components/EmptyState.tsx` a secondary action
  variant (default unchanged); E sets it in `ui/src/features/alerting/RulesPage.tsx` and renames
  the button, F sets it on Gespeicherte Auswertungen (`AnalysesPage.tsx`).
- Status (Alerting): fixed in #547.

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
- Status: fixed in #547.

### UIP-22 Datenquelle: "Testen" and "Verbindung testen" for one action (polish)

- Where: data source page: header button "Testen", form footer "Verbindung testen", and the
  status note quotes "Verbindung testen". The access card says "Geteilt mit 0 Teams".
- Proposed fix: one label, "Verbindung testen", in the header too; the card heading "Teams" with
  the count as a quiet badge and "Mit keinem Team geteilt." as its empty text. Places:
  `ui/src/features/datasources/DataSourceEdit.tsx`, `TeamAccess.tsx`,
  `datasources.access.teams*`.
- Status: fixed in #547. Both buttons now read "Verbindung testen"; the access card is "Teams" with a quiet count badge.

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

### UIP-26 Dashboard right rail: "turned on" and "open" looked the same (dropped)

- Seen on `902a9308`: the Variablen and Anmerkungen toggles of the right rail carried the same
  tint as the open Gliederung button.
- Why dropped: #533 (534a487f) removed the right rail; its options moved into the dashboard
  toolbar. The next pass checks the new toolbar options.

### UIP-27 Gliederung: "0 Zeilen, 4 Panels" (dropped)

- Why dropped: #533 (534a487f) removed the outline.

### UIP-28 Fragen: the allowed source looks unchecked (polish)

- Where: `/ask`, panel "Kontext und Steuerung" > Erlaubte Quellen "1 von 1": the one source has
  an empty checkbox while the composer shows it as chosen.
- Proposed fix: the checkbox mirrors the composer's chosen sources (checked here), and changes
  in either place update the other. Place: `ui/src/features/ai/chat/AskPage.tsx`.
- Status: fixed in #547. With none chosen every open source shows checked; unchecking one chooses the others, the only one stays chosen (the composer cannot take it off either).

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
  Still so on `176f0a75`: both entries use `icon: "members"`
  (`ui/src/features/dashboards/DashboardToolbar.tsx:265` and `:273`); the `lock` icon at `:430`
  belongs to the locked Edit button of a dashboard managed by files, not to "Zugriff…".
- Proposed fix: a key icon for "Zugriff…" (not `lock`, which already means "managed by files"
  in the same toolbar). Place: `ui/src/features/dashboards/DashboardToolbar.tsx`.

### UIP-34 Help pages: list items lose their second paragraph (minor)

- Where: `/help/getting-started` (Erste Schritte > Einrichtung) and the same handbook article.
  Shot: `ui-pass-086/uip-34-help-lists-1280.png`.
- Problem: in the list "Datei", "Windows" and "Linux" the paths and commands that belong to an
  item fall out of the list and stand as unindented paragraphs; the bullets end after the
  first line.
- Proposed fix: the handbook's Markdown renderer (`ui/src/handbook/markdown.ts`) keeps indented
  continuation lines and code inside the list item; add a case to `markdown.test.ts`. If the
  source text is not indented, indent it in the guide.
- Fixed in a1dbaebf5: the handbook's parser and article already kept these items; the help
  route (`/help/<page>`, `src/help/HelpPage.tsx`) drew the guide with the text-panel renderer,
  which knows only flat lists. It now draws the handbook's tree (`src/help/GuideBlocks.tsx`).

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
- Fixed in 2a3ee53ff: the full hash is `sha256-6YE/syxPQAN7SXseO8mo/49Y7EBTP+YCHBYjf+v6Wik=` and
  belongs to CodeMirror's `<style>` element (Chrome words a refused element the same way as an
  attribute), written by `style-mod` on every page with an editor, at every width; the UI only
  mirrored it afterwards. `style-mod` now mounts into a constructed sheet for the document as
  well (`editorStyles.ts`), so no element is written and nothing is reported; the policy is
  unchanged. `editor-csp.spec.ts` checks it with the step picker open.
- Second cause, found by the gate of #544 (`data.spec`, `documents.spec`): typing over a
  selection (select all, then type) let the browser edit the highlighted text, and Chrome kept
  the first token's look in a `<span style="font-weight: 600;">` (`sha256-PZ34nvhNd2GJWH0zTDBjQP3K/Kdp5AfPgEmhCOmjMgI=`,
  the SQL keyword; `sha256-pidlgh2QR1kBfjsniUY/vU7yDoxuXtjA1xJEXXIYndA=` in the MongoDB stage).
  It sat inside `.cm-content`, which the console guard exempts, and the notice budget that
  CodeMirror's `<style>` element used to grant hid it. `editorInput.ts` now applies text typed
  over a selection as CodeMirror's own transaction; `editor-csp.spec.ts` types over the
  highlighted query and checks that nothing is reported.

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

Batch K comes first: it holds every shared kit piece the other batches build on (menu
placement, `Switch`, `SegmentedControl`, `ListToolbar`, the `EmptyState` secondary action, the
select caret, `FigureTile`, `Tabs`). It adds components and changes their look without moving
any screen to them. Batches A to F start after K has merged (A may start at once, it uses none
of K's pieces) and then touch disjoint files: each owns the feature folders listed and moves
only its own screens to the new components. UIP-1 is the large item; batch A gets a builder of
its own.

| Batch | Findings | Files it owns |
| --- | --- | --- |
| K Kit (first) | UIP-3, UIP-8 (and UI-6), UIP-11 (look and component), UIP-13 (component), UIP-14, UIP-15 (component), UIP-19 (`EmptyState` variant), UIP-38 | `ui/src/components/**` (`menuPlacement.ts`, `FigureTile.tsx`, `figureTile.css`, `select.css`, `field.css`, `Tabs.tsx`, `EmptyState.tsx`, new `Switch`, `switch.css`, `SegmentedControl`, `ListToolbar`, `kitBaseline.json`), the `.settings-switch` block of `ui/src/styles/components.css` (moved out) |
| A Shell on phones | UIP-1, UIP-31, UIP-32 | `ui/src/shell/**`, `ui/src/components/Breadcrumbs.tsx`, the `.shell` rules of `ui/src/styles/components.css` |
| B Settings | UIP-29, UIP-30, UIP-11 and UIP-13 for settings, plugins, sign-in and graph patterns | `ui/src/features/settings/**`, `ui/src/features/plugins/**`, `ui/src/auth/auth.css`, `ui/src/features/graphPatterns/patterns.css` |
| C Verwaltung | UIP-5, UIP-6, UIP-7, UIP-13 (`admin.css`, `sso.css`), UIP-15 (Benutzer), UIP-16, UIP-17, UIP-39; UIP-4 after #518 | `ui/src/features/admin/**`, `ui/src/i18n/*/admin.json`, `ui/src/i18n/*/shell.json` |
| D Dashboards, panel editor, sharing | UIP-11 and UIP-13 for `ShareDialog.tsx`, `toolbar.css`, `sharing.css`; UIP-12, UIP-15 (dashboards list), UIP-23, UIP-24, UIP-25, UIP-33, UIP-37 | `ui/src/features/dashboards/**`, `ui/src/features/sharing/**`, `ui/src/i18n/*/{dashboards,dashboardTools,toolbar,sharing}.json` |
| E Sources, alerting, reports, usage, Fragen | UIP-2, UIP-10, UIP-13 (`datasources.css`), UIP-18, UIP-19 (Alerting), UIP-21, UIP-22, UIP-28 | `ui/src/features/{datasources,alerting,reports,usage,ai}/**`, their i18n namespaces |
| F Explore, analyses, handbook | UIP-13 (`analyses.css`), UIP-15 (analyses), UIP-19 (analyses), UIP-20, UIP-34, UIP-35, UIP-36 | `ui/src/features/analyses/**`, `ui/src/analysis/**`, `ui/src/handbook/**`, `ui/src/i18n/*/analyses.json` |

Batch K landed in #540 (branch commits named in the table). Besides `ui/src/components/**`, it
also touches `ui/src/styles/components.css` (the `.settings-switch` block moved out, the `.tabs`
block), `ui/src/styles/tokens.css`, `ui/src/shell/shellUx.css` (the Start tile label, batch A's
folder), `ui/src/features/usage/UsagePage.tsx` and `usage.css` (the Nutzung tile labels, batch E)
and `ui/src/pages/HomePage.tsx`; batches A and E start from `main` after #540. Hand-written
`settings-switch`, `segmented-control`, `list-toolbar` and `labelled-select` classes now count in
`kitBaseline.json`, so a screen moved to `Switch` lowers its count. The kit's segmented control is
`segmented-control` (`auth.css` already owns `.segmented`).

Overlaps that remain, stated so builders expect them:

- `ui/src/styles/components.css`: K removes the `.settings-switch` block, A changes the `.shell`
  rules. Different blocks of one file; the later batch merges `origin/main` first.
- PR #518 (in the gate) rewrites `ui/src/features/admin/org/MembersPage.tsx` and touches
  `admin.css` and `i18n/*/dashboards.json`. UIP-4 waits for #518; the Mitglieder part of UIP-15
  is settled by #518 and dropped; C and D merge `origin/main` after #518 before they start.
- UIP-31 (breadcrumbs on phones) lands with or after UIP-1, both in A.
- #544 (F, UIP-36) changes `ui/src/features/datasources/editors/editorStyles.ts` and
  `CodeMirrorEditor.tsx` in batch E's folder: E merges `origin/main` before touching the query
  editor.

Each batch adds a release note fragment under "## Fixed" and keeps the README screenshots
current where a shown screen changes.

Batch C landed in #545 (713c4db8c, a54215839, 0d4ad59aa, 2c0a3e68a), on top of #540:

- UIP-4: below a 40rem list width each person is a stacked block (container query on the
  card); the table roles stay spelled out (`STACK_ROLES`). The other admin tables with more
  than three columns were checked at 360 by `e2e/layout.spec.ts` (service accounts, shares)
  and needed nothing; Benutzer and a team's members are lists, not tables.
- UIP-5: `ui/src/features/admin/auditTexts.test.ts` scans `server/src` for `action: "…"` and
  fails for an action without `admin.auditAction.*` in both languages. It found 15 more
  actions without a text besides `datasource.ai_access_changed` (password reset, recovery
  code, backup target, mail server, map tiles, org purge, app roles, refused plugin package,
  SCIM token creator, team space admin access, ACME, certificate request, confirmed address,
  second factor set up). Start falls back to that text where it has no sentence of its own;
  `shell.start.changeOf.datasource.ai_access_changed` is added. Actions built at run time
  (`format!`) are outside the scan.
- UIP-6: UI only. The server already sends `resourceName` (the current name, where the viewer
  may see the resource, `server/src/routes/audit.rs`), so no server change was needed. Fields
  that are ids, hashes or nested values go under "Details"; empty and null values are left out;
  field names, built-in roles and changed-key lists are written in words.
- UIP-7: `ui/src/features/admin/components/DateField.tsx`, a typed `yyyy-mm-dd` field with the
  dashboard calendar (`features/dashboards/Calendar.tsx`); a day that does not exist
  (2026-02-30) shows a field error and filters nothing. The person's own regional format is not
  there yet (regional format PR), so the field takes ISO dates as the time range input does.
- UIP-16: "Server-Admin" and "Gesperrt" moved into the row menu with a confirmation each
  (making and removing a server admin is new; locking and giving up one's own role had one);
  the row shows a "Server-Admin" badge. Rollen got the same "…" menu for Löschen….
- Bundle budget: the first page load stays within its budget. The Audit-Log's texts (field
  and resource names, the date field) live in the deferred `serverAdmin` catalog and load with
  the Audit-Log, the service accounts and a server's org page; the date field, audit entry and
  Mitglieder phone rules are their own CSS files that load with those screens.
- Mitglieder: the card's title was "Mitglieder" like the page's (since #518), which failed
  `a11y.spec.ts` (landmark-unique) and `editor-csp.spec.ts` (two headings "Members"); the card
  is now titled "Personen".

## Known items seen again

| Item | Seen in this pass | Status |
| --- | --- | --- |
| UI-6 Nutzung tiles cut labels | Nutzung at 1280, both languages | labels fixed in #540 (aa19f3713); the layout shift (CLS) stays open |
| UI-7 Data source kinds cut descriptions | Datenquelle hinzufügen at 1280 | fixed in #547 (two lines, full text as the card's title) |
| UI-19 Dashboard edit toolbar on phones: "…" alone | dashboard view at 360 (refresh and share icons on one row, "…" after them) | open |
| UT-1 / UT-21 time picker | not clipped any more; opens with its right edge on the button (see UIP-9, dropped) | fixed in af42fa50 |
| UW-M3 lists stop at the content width | Start, Dashboards, Mitglieder, Alerting at 2560 still span the window | open |
| UW-M4 reading-width pages centred | settings and data source page at 2560 still hug the left | open |
| UW-S1 Start stretches at large widths | Start at 2560: tiles 550 px wide, rows 2 200 px | open |
| UW-M2 kind descriptions cut while the form half is empty | Datenquelle hinzufügen at 1280 | open |

## Not covered

Left for a later pass (the "0.8.6 UI pass, part 2"), on a fresh build of `origin/main` once
the batches above have landed:

- Graph canvas, explorations and the graph source: Docker was not running on 2026-12-07 (checked
  again at the review), so `instance-start --graph` could not seed Neo4j; traces and logs too
  (no Tempo or Loki source in the demo seed).
- Kiosk and TV mode, playlists in play, public links and snapshots as a visitor: they need a
  second build of the new `origin/main` (#533 changed the dashboard toolbar these modes start
  from), which this revision did not do; UI-1 (kiosk focus) stays open meanwhile.
- The dashboard toolbar options that replaced the right rail in #533.
- The setup wizard past its first step, the contrast theme and forced colours.
- Hover states were checked on the crawled triggers only (each was hovered before its click);
  focus rings were checked in code (`:focus-visible` only) and on the auto-focused fields seen
  in the shots, not by a keyboard walk.
