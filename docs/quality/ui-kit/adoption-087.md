# Kit adoption on the way to 0.8.7 (audit 2026-12-11)

Is the whole UI still built on the Kalzit kit (`ui/src/components`: Button, IconButton, Field,
TextField, Select, Checkbox, Switch, SegmentedControl, Menu, ToolbarMenu, ContextMenu, List,
ListToolbar, Table, Card, Badge, Tag, Notice, Hint, Dialog, Drawer, Popover, FloatingTooltip, Tabs,
Pagination, Progress, Avatar, Kbd, …)? Measured on `c091cd26b` (`origin/main`, 2026-12-11) against
the tags `v0.8.4`, `v0.8.5` and `v0.8.6`. Board 577 (KitCss087: cascade layers, kit move) is the
approved target.

Nothing is changed here. Every finding has the status "not fixed (proposed)" until a fix PR names
its commit.

## How it ran

- Guards run: `vitest run --maxWorkers=2 src/components/kit.test.ts src/styles/styles.test.ts
  src/styles/cascade.test.ts src/guards.test.ts src/featureStyles.test.ts src/i18n/i18n.test.ts`
  (6 files, 1,525 tests, all pass); `npm run check` (Biome, 1,807 files, clean);
  `npm run typecheck` (clean).
- Baselines read from `ui/src/components/kitBaseline.json` and `ui/src/styles/cascadeBaseline.json`
  at each tag (`git show`).
- Raw elements, roles and local class names counted in all `.tsx`/`.ts` files outside
  `components/`, tests and catalogs left out, comment lines left out. "Area" is the folder below
  `features/` or `panels/`, otherwise the top folder.

## What the guards hold today

| Guard | What it checks | State |
|---|---|---|
| `kit.test.ts`, raw kit classes | hand-written kit class names (`"button button--primary"`, `"field"`, `"menu__item"`, …) per file may only shrink; the baseline cannot rise against main unless the scan changes | 1,474 uses in 217 files, passes |
| `kit.test.ts`, kit sheets | no area sheet restyles a kit class on its own | 0 offenders |
| `kit.test.ts`, context menus | no module opens its own right-click menu | 0 |
| `cascade.test.ts` | ties between sheets in a layer and area rules that set the look of a kit element may only shrink | 494 ties, 549 restyles |
| `styles.test.ts` | literal colours only in `tokens.css`; spacing, font sizes, radii, weights, durations from tokens; focus only `:focus-visible`; no accent or status colour on frames of selected/current elements; no coloured bar on the left | all pass, 0 exceptions |

Accent borders, outlines, glows and left bars for selected states (CLAUDE.md): **0 found**, and
`styles.test.ts` would fail on a new one. One-off colours in CSS: **0** outside `tokens.css` and the
themes. One-off sizes in CSS: 8 `px` values, all in transforms of icon animations
(`styles/components.css:47-206`) and one 2 px minimum width (`panels/trace/trace.css:645`).

## Measured

### Hand-written kit classes (the guard's baseline)

| Area | v0.8.4 | v0.8.5 | v0.8.6 | now | change |
|---|---|---|---|---|---|
| features/dashboards | 360 | 360 | 349 | 348 | -12 |
| features/datasources | 208 | 208 | 207 | 207 | -1 |
| features/alerting | 156 | 156 | 159 | 141 | -15 |
| features/admin | 135 | 135 | 137 | 137 | +2 |
| analysis | 94 | 94 | 93 | 93 | -1 |
| features/settings | 85 | 85 | 85 | 84 | -1 |
| auth | 69 | 69 | 69 | 69 | 0 |
| features/ai | 60 | 60 | 62 | 62 | +2 |
| panels/graph | 56 | 56 | 54 | 54 | -2 |
| features/analyses | 56 | 56 | 50 | 50 | -6 |
| features/graphPatterns | 32 | 32 | 32 | 32 | 0 |
| features/plugins | 27 | 27 | 27 | 27 | 0 |
| documents | 21 | 21 | 21 | 21 | 0 |
| features/reports | 19 | 19 | 19 | 19 | 0 |
| panels/fieldConfig | 18 | 18 | 18 | 18 | 0 |
| features/sharing | 13 | 13 | 13 | 12 | -1 |
| 22 smaller areas | 101 | 101 | 100 | 100 | -1 |
| **total** | **1,510** | **1,510** | **1,495** | **1,474** | **-36** |

The rises (admin +2, ai +2; files `ServiceAccountsPage`, `UpdatesPage`, `LocalTab`,
`ProviderDialog`, `SamlDialog`, `AiServerSection`, `AiAccessSection`, `AlertingSourceSection`,
`UserPage`) came with #540, which widened the scan to switches, segmented controls and list
toolbars; the guard allows that. No file added raw kit classes without a scan change.

### Raw elements and local re-implementations (not covered by any guard)

| Kind (outside the kit) | Total | By area (largest first) |
|---|---|---|
| raw `<button>` | 499 | dashboards 168, datasources 47, ai 39, panels/graph 38, alerting 34, auth 29, analysis 24, analyses 24, shell 12, admin 11, logs 10, documents 9, handbook 8, panels/trace 5, 17 more 1-4 |
| raw `<input>` | 176 | settings 29, datasources 26, admin 17, dashboards 13, ai 10, panels/graph 10, analysis 9, alerting 9, reports 8, analyses 7, plugins 7, sharing 6, 12 more 1-5 |
| raw `<textarea>` | 27 | admin 6, settings 5, dashboards 4, ai 3, datasources 3, alerting 2, plugins 2, 2 more |
| raw `<select>` | 0 | |
| own `role="dialog"` | 13 | dashboards 4, shell 4, admin 2, provisioning 1, sharing 1, panels/graph 1 |
| own `role="menu"`/`"listbox"` | 15 | dashboards 5, analyses 2, shell 2, analysis 1, datasources 1, settings 1, handbook 1, fieldConfig 1, panels/graph 1 |
| own `role="tooltip"` | 1 | dashboards 1 |
| local chip/pill classes | 107 | alerting 32, ai 22, plugins 12, panels/graph 8, fieldConfig 7, analyses 6, datasources 4, pages 4, 8 more |
| local tab classes | 29 | dashboards 6, sharing 4, admin 3, plugins 3, reports 3, auth 2, alerting 2, datasources 2, 4 more |
| local badge classes | 14 | dashboards 4, alerting 3, settings 2, panels/graph 2, 3 more |
| local menu classes | 15 | dashboards 8, panels/graph 3, shell 2, reports 1, sharing 1 |
| local segmented controls | 14 | panels/graph 10, settings 3, panels/map 1 |
| local popups | 5 | panels/graph 2, provisioning 1, settings 1, handbook 1 |
| local dialog classes | 18 | plugins 12, alerting 2, sharing 2, analysis 1, ai 1 |
| literal hex colours in TS/TSX | 6 | settings 2, fieldConfig 2, panels/graph 2 |

Raw `<button>`/`<input>`/`<textarea>` stood at 783 on `v0.8.4` and stand at 702 now (-81). Only two
files added raw elements since then (`features/dashboards/AddPopover.tsx` 3,
`panels/graph/GraphPanelParts.tsx` 1). A share of the raw buttons is legitimate (canvas hit
targets, rows that are one big button, the kit's own `buttonClass()` used on a `<button>`), so the
numbers are an upper bound for migration work, not a count of defects.

## Findings

### KIT-01 (high): the guard does not see raw elements with their own classes

- **Where:** `ui/src/components/kitScan.ts` (`RAW_FAMILIES`) and `kit.test.ts`.
- **Current:** the guard counts only kit class names written by hand. A `<button
  className="graph__segment">`, a `<div role="dialog" className="graph-filterbar__popup">` or a
  `className="alert-chip"` is invisible to it, so new code since 0.8.4 could (and did) build local
  controls without any count rising: 499 raw buttons, 176 inputs, 27 textareas, 13 own dialogs,
  15 own menus, 107 local chips, 29 local tabs, 14 local segmented controls outside the kit.
- **Fix:** a second baseline in the same test, per file and kind: raw `<button>`, `<input>`,
  `<textarea>`, `role="dialog"|"menu"|"listbox"|"tooltip"` and class names ending in `__segment`,
  `-chip`, `__chip`, `__tabs`, `__popup`, `-badge`, `__badge`. Shrink only, like the class
  baseline; explicit exemptions with a reason (canvas hit targets, chart tooltips, the command
  palette's combobox).
- **Status:** not fixed (proposed).

### KIT-02 (medium): the migration to the kit stalls

- **Where:** `kitBaseline.json`.
- **Current:** 1,510 → 1,474 hand-written kit classes over four releases (-2.4 %). The 0.8.4
  decision (whole UI migrated to the kit) is about 98 % open by this count. Largest files:
  `alerting/ContactPointsPage.tsx` 42, `dashboards/PanelEditor.tsx` 37, `dashboards/ToolDialogs.tsx`
  35, `dashboards/DashboardSettingsPage.tsx` 32, `datasources/DataSourceForm.tsx` 32,
  `analysis/StepsEditor.tsx` 31, `datasources/editors/TraceQueryEditor.tsx` 30,
  `alerting/PolicyEditorPage.tsx` 26, `datasources/editors/MongoQueryEditor.tsx` 24,
  `analysis/TableStepForms.tsx` 22.
- **Fix:** migrate by area in PRs of one area each (see the fix plan), each lowering the baseline
  with `npm run kit:baseline`.
- **Status:** not fixed (proposed).

### KIT-03 (medium): the graph panel restyles kit elements and builds its own controls

- **Where:** `ui/src/panels/graph/**` (code of 0.8.4-0.8.7: held results, filters, time bar,
  explorations, style, quick actions; most of these files were extended, not created, since
  0.8.4).
- **Current:** 111 of the 549 restyles in `cascadeBaseline.json` are in `panels/graph` (second only
  to dashboards, 124). 54 hand-written kit classes, 38 raw buttons, 10 raw inputs. Local
  re-implementations: segmented control `graph__segment` (10 uses, e.g.
  `filters/FilterBar.tsx:347`; kit: `SegmentedControl`), popups `graph-filterbar__popup` with
  `role="dialog"` (`filters/FilterBar.tsx:521-525`) and `graph-layouts__popup`
  (`layouts/LayoutMenu.tsx`, with its own `role="menu"`; kit: `Popover`, `Menu`), menus
  `graph-timebar__menu`, `graph-timebar__play-menu`, `graph-quick__menu` (kit: `ToolbarMenu`),
  chips `graph-filterbar__chip(s)`, `graph-search__chip`, `graph-sheet__chip` (kit: `Tag`), badge
  `graph-style__badge` (kit: `Badge`), `menu__item graph-history__step` written by hand
  (`canvas/ToolStrip.tsx:370`), entries `graph-filterbar__entry` as raw buttons
  (`timebar/TimeBar.tsx:1519`, 8 raw buttons in that file).
- **Fix:** after #602 and #604 merge: SegmentedControl for `graph__segment`, Popover for the two
  popups, ToolbarMenu for the time bar and quick menus, Tag for the chips, Badge for the style
  badge; then lower both baselines.
- **Status:** not fixed (proposed).

### KIT-04 (medium): local chips instead of the kit's Tag

- **Where:** 107 class uses: alerting 32 (`alert-chip`, `GroupedMessage.tsx`, `policyParts.tsx`,
  `ContactPointsPage.tsx`, `RulesPage.tsx`, `SilencesPage.tsx`), ai 22 (`ai-chip`, `ask-chip`,
  `ask-question__chips` in `chat/AskPage.tsx`, `chat/ChatTurn.tsx`), plugins 12, panels/graph 8,
  fieldConfig 7 (`color-field__chip`, `colors-editor__chip`), analyses 6 (`analysis-chip`,
  `analysis-picker__chips`), datasources 4 (`ds-chip`), pages 4 (`HomePage.tsx`), 8 more.
- **Fix:** `Tag` (with its removable and selectable variants) per area; colour swatches in
  fieldConfig may stay as a kit-styled swatch inside a Tag.
- **Status:** not fixed (proposed).

### KIT-05 (medium): own dialogs, popovers and menus

- **Where:** `role="dialog"` outside the kit in `features/admin/server/AccountDialogs.tsx`,
  `features/admin/server/UserPage.tsx`, `features/dashboards/AddPopover.tsx` (new since 0.8.4),
  `AdhocFilters.tsx`, `PanelProblem.tsx`, `RangePopover.tsx`, `features/provisioning/ManagedBadge.tsx`
  (`managed__popover`), `features/sharing/PublicPages.tsx:599` (`share-range__menu`),
  `panels/graph/filters/FilterBar.tsx`, `shell/AppShell.tsx`, `CommandPalette.tsx`,
  `ShortcutsHelp.tsx`, `useSidebarPeek.ts`; local dialog classes `plugin-dialog` (12), `alert-dialog`,
  `share-dialog`, `ai-dialog`, `step-catalog__dialog`. `role="menu"`/`"listbox"` in
  `analysis/StepCatalog.tsx`, `features/analyses/AnalysisPicker.tsx`, `OpenDialog.tsx`,
  `features/dashboards/DashboardLinks.tsx`, `PanelMenu.tsx`, `panelShortcuts.ts` (2),
  `VariableMultiSelect.tsx`, `features/settings/SettingsLayout.tsx`, `handbook/HandbookSearch.tsx`,
  `panels/fieldConfig/LegendValuesField.tsx`, `panels/graph/layouts/LayoutMenu.tsx`. Local menu
  classes: `dash-links__menu`, `panel-menu`, `variables__menu`, `split-control__menu`,
  `top-bar__menu`, `shell__pin-menu`, `report-table__menu`, `share-range__menu`.
- **Fix:** `Dialog`/`Drawer`/`Popover`/`Menu`/`ToolbarMenu` where they fit. Exempt by name (with a
  reason in the new baseline of KIT-01): the command palette and the code editor's completion list
  (comboboxes), the sidebar peek (shell flyout), the shortcuts sheet if it stays a full-screen
  overlay.
- **Status:** not fixed (proposed).

### KIT-06 (medium): local tabs instead of the kit's Tabs

- **Where:** 29 class uses: `lower-pane__tabs`, `save-changes__tabs`, `settings__variables-tabs`
  (dashboards 6), `share__tabs` (sharing 4), admin 3, plugins 3, reports 3, auth 2, `alert-tabs`
  (alerting 2), `ds-drawer__tabs` (datasources 2), `code-where__tab(s)`, `help__tab`, `thumb__tab`,
  `tabs__tab`.
- **Fix:** `Tabs` from the kit (keyboard handling and the neutral current state come with it).
- **Status:** not fixed (proposed).

### KIT-07 (low): local segmented controls outside the graph

- **Where:** `outbound__segment` (`features/settings`, 3 uses, new in #574 network profiles),
  `map-panel__segment` (`panels/map`, 1).
- **Fix:** `SegmentedControl`. The settings use conflicts with the settings builder; do it there.
- **Status:** not fixed (proposed).

### KIT-08 (low): local badges

- **Where:** `panel-card__badge`, `alert-badge`, `ds-badge`, `settings-badge`, `nav-link__badge`,
  `picker__badge`, `panel-interplay__badge`, `target__badge`, `graph-style__badge` (14 uses).
- **Fix:** `Badge`.
- **Status:** not fixed (proposed).

### KIT-09 (low): one hand-made tooltip

- **Where:** `features/dashboards/PanelCard.tsx:1897` (`panel-card__about-text` with
  `role="tooltip"`), and `shell` `rail-tooltip`.
- **Fix:** `FloatingTooltip`. The chart tooltips (`ts__tooltip*` in `panels/timeseries`, readout
  tooltips in `panels`) are chart overlays and stay.
- **Status:** not fixed (proposed).

### KIT-10 (low): literal colours in TS/TSX

- **Where:** `features/settings/rows.tsx:887` `"#2563eb"` (start colour of the custom accent
  picker), `:950` and `panels/fieldConfig/ColorField.tsx:203` `"#000000"` (value of a native colour
  input without a value), `panels/fieldConfig/ColorsEditor.tsx:289` `"#6aa3d8"` (default free
  colour), `panels/graph/colors.ts:73` `"#000"` and `panels/graph/style/iconAtlas.ts:77` `"#fff"`
  (canvas scratch and atlas strokes).
- **Fix:** take the accent default and the free colour from the palette tokens
  (`getComputedStyle` as the graph colours already do); the `<input type="color">` fallback and the
  canvas mask colours are technical and may stay with a comment. No guard covers TS; add the case
  to KIT-01's scan.
- **Status:** not fixed (proposed).

### KIT-11 (low): pixel values in CSS outside the tokens

- **Where:** `styles/components.css:47, 52, 56, 135, 195, 202, 206` (transform origins and offsets
  of the animated icons), `panels/trace/trace.css:645` (`2px` minimum bar width).
- **Fix:** none needed for the icon transforms (they belong to the 24-unit icon grid); the trace
  bar may use the hairline token if one is added. Listed for completeness.
- **Status:** not fixed (proposed).

## Fix plan

At most one area per PR, so each lowers its own baseline and the review stays small.

1. **Guard for raw elements** (KIT-01): `kitScan.ts`, `kit.test.ts`, a new baseline file. Touches no
   screen; no conflict with #602, #604 or `ux/settings-frame`. Do this first, so nothing new slips
   in while the rest migrates.
2. **Alerting** (KIT-02/04/05/06/08): `features/alerting` (141 classes, 34 raw buttons, 32 chips).
   No conflict.
3. **Dashboards** (KIT-02/05/06/08/09): `features/dashboards` (348 classes, 168 raw buttons),
   split in two PRs: panel editor and tool dialogs, then the rest. No conflict.
4. **Data sources and query editors** (KIT-02): `features/datasources` (207). No conflict.
5. **AI, analyses, analysis, plugins, documents** (KIT-02/04/05): one PR per area. No conflict.
6. **Graph** (KIT-03, KIT-10 graph part): `panels/graph`, after #602 and #604 merge (both change
   `panels/graph/held`, `GraphPanel.tsx`, `GraphPanelBody.tsx`, `graph.css`, `exploration`).
7. **Verwaltung and Konto** (`features/admin`, `features/settings`, `features/security`, KIT-07):
   inside or after the settings builder `ux/settings-frame`; doing it separately now would conflict.
8. **Sharing** (`features/sharing`, 12 classes, `share__tabs`, `share-range__menu`): after #602
   (it changes the sharing catalog only, so the code may go earlier if needed).

Each PR runs the kit, cascade and style guards, the area's unit tests and its `@smoke` e2e flows,
and updates the visual baselines of the screens it touches.
