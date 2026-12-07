# Layout rules and glitch sentinels: findings on main

What the layout relation rules (`ui/e2e/support/layout-rules.ts`) and the glitch sentinels
(`ui/e2e/support/glitches.ts`) report on main when they came (release 0.8.5, branch
`test/ui-layout-sentinels`). How the checks work and how to extend them: `ui/e2e/README.md`.

Runs behind this list (Windows, Chromium, 4 workers, e2e build of the branch):

- the whole Chromium e2e suite once, with the sentinels on;
- the `@smoke` set and a set of specs (a11y, layout rules, shell, conflict, sharing, passkey
  sign-in) after the last sentinel changes;
- `layout-rules.spec.ts` (64 tests: 62 main pages and 2 detail pages, each at 360, 768, 1280 and
  2560 px, light and dark, plus the open header menu).

No product bug is fixed in this pull request; each finding names a proposed fix and stays open
until a fix lands (then its status gets the commit, and its key leaves `KNOWN_GLITCHES` or
`layout-rules.known.json`).

## Layout rules

No violation on main: every main page keeps its header actions beside the title, buttons of one
row at one height and apart, labels on one line inside their buttons and popups inside the
viewport and next to their trigger, at all four widths and in both themes.
`ui/e2e/layout-rules.known.json` is empty, so the rules gate from the start.

The bug that started this (5 Dec, the "..." menu of the Team page under the title at 360 px,
fixed in #511) is reproduced by the last test of `layout-rules.spec.ts`: with the heading's style
from before the fix, the rule reports `header-actions-wrapped`; with today's style it reports
nothing.

## Glitch sentinels

The whole Chromium suite (784 tests: 725 passed, 59 skipped for services that do not run locally)
recorded 106 findings in 96 tests: 54 layout shifts, 36 long frames, 12 focus losses, 1 scroll
jump, 1 error toast and 2 duplicate requests. The scroll jump (`shell.spec.ts` scrolls the page
itself) and the error toast (`updates.spec.ts` uploads a file that is no update) are what those
tests provoke; both are declared with `glitches.allow` and are no findings. Duplicate
`POST /api/dashboards/:id/views` across reloads were a fault of the sentinel (one counter for all
pages) and are gone since requests are compared per page and document. A document starts with a
navigation request of the page's main frame; a route change inside the app sends none and stays
in the same document, so a save sent twice around it is still a duplicate. The long frames are
discussed under SEN-11.

The keys of SEN-1 to SEN-10 are in `KNOWN_GLITCHES` (`ui/e2e/support/glitch-policy.ts`), so the
report marks them as known and a new finding stands out. Every category is report-only;
`GATING` may turn one on only once its known entries are gone.

Severity: medium = a person notices it in normal use (content jumps, keyboard focus lost after
an action); low = rare, small or only in tests; none of them breaks a task.

| Id | Category | Where | Severity | Status |
|---|---|---|---|---|
| SEN-1 | layout shift | Start page (`/`): pairs, sections, stat tile values | medium | not fixed |
| SEN-2 | layout shift | Audit log (`/admin/audit`, `/admin/server/audit`): filters, pager | medium | not fixed |
| SEN-3 | layout shift | Usage (`/admin/usage`): cards, shift up to 0.612 | medium | not fixed |
| SEN-4 | layout shift | Service accounts (`/admin/service-accounts`): card grid | low | not fixed |
| SEN-5 | layout shift | Explore (`/explore`): help start section | medium | not fixed |
| SEN-6 | layout shift | Settings sections (organization, data sources, plugins, profile): cards | medium | not fixed |
| SEN-7 | layout shift | Members lead text, organization breadcrumbs, handbook footer | low | not fixed |
| SEN-8 | focus lost | Dialogs and the managed popover: focus falls to `<body>` after confirm or close | medium | not fixed |
| SEN-9 | focus lost | Time picker and toolbar menus closed by a resize or outside action | low | not fixed |
| SEN-10 | duplicate request | Sign-in: `POST /api/auth/passkey/options` twice | low | not fixed |
| SEN-11 | long frame | First load of `/login`, one Explore frame; machine-dependent | low | not fixed (not in the known list) |

### SEN-1: the Start page moves while its data loads

- Where: `/` at all widths; `div.start > div.start__pair`, `div.start > section`,
  `section.start__section`,
  `span.stat-tile__value` (seen in about 20 tests that start on the Start page).
- Problem: sections and stat tiles grow once their queries answer and push the content below
  them down; shifts of 0.11 to 0.17 without input.
- Proposed fix: give the sections and stat tiles their final height while loading (skeleton rows
  of the same size as the loaded rows, a fixed line height for the stat value).

### SEN-2: audit log filters and pager move

- Where: `/admin/audit` and `/admin/server/audit`; `div.admin-filters > div.field`,
  `div.admin-audit > div.admin-pager`.
- Problem: the filter fields and the pager move when the first page of entries arrives
  (0.14 to 0.25).
- Proposed fix: render the filter bar at its final size from the start and reserve the table
  height (or put the pager above the rows) while loading.

### SEN-3: usage cards jump in

- Where: `/admin/usage`; `section.admin-section > div.usage`, `div.usage > section.usage-card`.
- Problem: the cards appear after the counts load and move the whole section, up to 0.612, the
  largest shift seen.
- Proposed fix: render the cards with placeholder values and fixed size before the counts
  arrive.

### SEN-4: service account grid moves

- Where: `/admin/service-accounts`; `section.admin-section > div.admin-sa-grid`.
- Problem: the grid moves when the list loads (0.19).
- Proposed fix: same loading frame as the other admin lists (fixed-height empty state or
  skeleton cards).

### SEN-5: Explore help start moves

- Where: `/explore`; `div.explore__main > section.help-start`, seen in 14 tests.
- Problem: the help start section moves when the rail and the source picker settle (0.11).
- Proposed fix: give the rail its width from the first frame and render the help start only
  once the source is known, or reserve its place.

### SEN-6: settings cards appear late

- Where: `/settings/organization`, `/settings/datasources`, `/settings/plugins`,
  `/settings/profile`; `section.settings-section > .card` and similar.
- Problem: the cards arrive after their data and push the page (0.12 to 0.29).
- Proposed fix: one shared settings loading frame of the card's size (the kit's Card with a
  loading state).

### SEN-7: small shifts on members, organization and handbook pages

- Where: `/members` (`section.admin-section > p`), `/admin/server/organizations/:id`
  (`ol.breadcrumbs__list > li.breadcrumbs__item`), `/handbook/explore`
  (`article.hb-article > footer.hb-footer`).
- Problem: the members lead text and the organization breadcrumb take their final text late; the
  handbook footer moves when the article's images or examples load (0.12 to 0.27).
- Proposed fix: render the lead and the breadcrumb label with their final text (or a fixed-width
  placeholder) and give handbook images their size.

### SEN-8: focus falls to the page after a dialog closes

- Where: dashboard save (large dialog), share and snapshot footers, Explore save dialog, silence
  delete (`/alerting/silences`), the managed popover on dashboards.
- Problem: after the confirm or close button, the dialog unmounts and focus lands on `<body>`
  instead of the control that opened it, so keyboard and screen reader users start again at the
  top of the page.
- Proposed fix: the kit's Dialog (and the managed popover) return focus to the opener on close,
  or to a named next target when the opener is gone (for a delete, the list).

### SEN-9: focus lost when a menu or the time picker closes on its own

- Where: dashboard time picker (`body > div.time-picker`), toolbar and pin menus
  (`div.menu.toolbar-menu__list`), seen when a test resizes the viewport or clicks elsewhere.
- Problem: the popup closes and its focused item disappears without focus going back to the
  trigger.
- Proposed fix: return focus to the trigger whenever a popup closes while it holds focus, not
  only on Escape.

### SEN-10: passkey options asked for twice

- Where: `/login` with passkey autofill; `POST /api/auth/passkey/options` sent twice within about
  20 ms with the same body.
- Problem: the conditional passkey request starts twice (likely an effect that runs twice); the
  second challenge replaces the first on the server.
- Proposed fix: start the conditional request once per page (a guard or an abort of the first)
  and reuse its challenge.

### SEN-11: long animation frames

- Where: first load of `/login` (`index.js`, `theme-boot.js`, 310 to 340 ms) and one Explore
  frame of 385 ms without script (style and layout).
- Problem: frames over 250 ms block input. Most long frames of the first full run (setTimeout
  "inline" scripts) came from the test harness (axe, `page.evaluate`) and are filtered out since;
  the a11y and smoke runs after the filter saw none. What is left depends on the machine and
  the parallel load.
- Proposed fix: none in the product yet. Before `long-frame` can gate, calibrate its threshold
  like `budget.spec.ts` does and repeat the measurement on the CI machines; then split the first
  load bundle if it stays over the limit. Not in `KNOWN_GLITCHES`, since the keys are not stable.

## Notes on the runs

- Cost: measured again on 6 Dec (12:40 to 12:48) with no local CI run (the lock checked before
  and after every run): the `@smoke` set, 3 alternating rounds each, summed test time 120.1 s
  with the sentinels off and 117.9 s on, wall time 41.7 s and 43.0 s. The difference is within
  the spread of the rounds. Other programs on the machine were busy during the measurement.
- Some earlier measurement runs on 6 Dec overlapped a local CI run on the same machine (its lock
  was checked wrongly as a file). Their numbers were replaced by the measurement above; the
  finding counts come from the full run after that lock was released. Timing-based findings
  (long frames) are the ones such load can change.
- The timing budgets (project `budget`) run without the sentinels.
