# End-to-end checks: layout rules and glitch sentinels

The e2e tests (`npm run e2e`, Playwright against the release binary; see "Testing contracts" in
`docs/ARCHITECTURE.md`) carry two checks beside their own assertions. Both start from what is
known on main and only let it shrink. Their findings on main are in
`docs/quality/ui/sentinels.md`.

## Layout rules

`support/layout-rules.ts` checks how the parts of a kit component stand to each other, which the
checks of one box at a time (overflow, overlap) cannot see. The kit components mark themselves:

| Mark                                                                             | Set by                                                         | Rules                                                                                                                              |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `data-layout="header"` with the parts `data-layout-part="title"` and `"actions"` | `Page`, the admin `Section`, the settings section              | `header-actions-wrapped`: compact actions (at most 40% of the row, as `--size-header-heading` leaves them) stay on the title's row |
| `data-layout="row"`                                                              | page and section actions, `Dialog` footers, `List` row actions | `row-unequal-height` (buttons of one size), `row-overlap`                                                                          |
| `data-layout="one-line"`                                                         | `Button`, `LinkButton`                                         | `one-line-wraps`, `text-overflow` (unless cut with an ellipsis and a title)                                                        |
| `data-layout="popup"`                                                            | `Menu`, the `Select` popup, `Dialog`                           | `popup-outside-viewport`, `popup-away-from-trigger` (more than 24 px from the control that opened it)                              |

`popup-outside-viewport` also judges a `data-layout="sheet"` drawn over the page (fixed, in the top
layer, or absolute), and lists laid over the page without a mark (`role="listbox"` or `"menu"`,
such as search results); a popup taller than the viewport says so.

`layout-rules.spec.ts` runs them on every main page (`support/pages.ts`) and on an organization
and a team page, at 360, 390, 768, 900, 1280, 1500 and 2560 px, in the light and the dark theme, and once more with
the first menu of the header's actions open. Pages open at 360 px and are widened from there, on
both devices. 360 and 390 px are phones: each page has a test of
its own for them, in a phone context (`isMobile`, `hasTouch`, so `pointer: coarse` styles apply)
at 360 x 780 and 390 x 844 (`PHONE_VIEWPORTS`); the other widths run on a desktop at 900 px high. It measures once the page holds still (two
measurements a frame apart agree), in the page (`measureLayout`), and judges the boxes in Node
(`judge`), so the rules are plain functions with unit tests (`support/layout-rules.test.ts`, run
by `npm test`). Five pages are tagged `@smoke` and run in the fast gate; the rest run in the full
suite. A last test proves the header rule on the bug of 5 Dec (#511): it puts the heading's style
from before the fix back and expects the rule to report the "..." menu under the title.

### The ratchet

`layout-rules.known.json` lists the violations main had when a rule came, by page, width, rule
and element (`parent > tag.class`, the same in every language and theme), each with a reason or
the finding's id in `docs/quality/ui/sentinels.md`. A page's test fails on a violation that is
not listed, and on a listed one it no longer shows ("fixed, remove it from ..."), so the list only
shrinks. Adding an entry is a decision for the review, with a reason; the unit test keeps the
list sorted, unique and pointing at real rules and widths.

### Adding a rule or a mark

1. Mark the component (`data-layout`, and `data-layout-part` for its parts) where it renders.
2. Measure what the rule needs in `measureLayout` (it runs in the page: no imports, everything
   inside the function).
3. Judge it in a `judge…` function, add the rule to `RULES`, and write unit tests with boxes that
   break the rule and boxes that keep it.
4. Run `layout-rules.spec.ts`; list what main shows in `layout-rules.known.json` with findings in
   `docs/quality/ui/sentinels.md`, or fix it in the same pull request.

## Focus rings and frames

Two geometric rules (`support/frame-rules.ts`, unit tests in `support/frame-rules.test.ts`) run
on every page of the sweep's list (`sweep/pages.ts`, held against the router), each in a spec of
its own with a ratchet list beside it (`<spec>.known.json`, same format and rules as
`layout-rules.known.json`):

| Spec                  | Rule                | What it checks                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `focus-rings.spec.ts` | `ring-clipped`      | The focus ring (outline with its offset, or a box-shadow with a spread) lies inside every ancestor that clips (`overflow` not `visible`, `contain: paint`), at 1280 and 1500 px, in three states: Tab through the page; a click on the entry of the current page, then ArrowDown; `element.focus()` on every focusable element after a key press. An element scrolled half out of its list is not counted. |
| `frames.spec.ts`      | `box-outside-frame` | Every element lies inside the padding box of its nearest ancestor that draws a frame on that side (a border, a background of its own, a shadow), at 360, 900, 1280, 1500 and 2560 px. Positioned content (popups, badges), the inside of SVG and canvas, and sides that clip are left out.                                                                                                                 |

Four pages of each run in the fast gate (`@smoke`: general settings, account, Start, a
dashboard); the rest in the full suite.

To seed or update one of these lists after a rule or a fix, run its spec with the JSON reporter
and let `tools/reseed-known.mjs` take the ratchet's messages over (new entries get the reason
you give, fixed ones go):

```sh
PLAYWRIGHT_JSON_OUTPUT_NAME=run.json npx playwright test -c e2e/playwright.config.ts \
  --project chromium --reporter=list,json e2e/focus-rings.spec.ts
node e2e/tools/reseed-known.mjs run.json e2e/focus-rings.known.json "seed 2026-12-15 (TG-1)"
```

## Glitch rules

`support/glitch-rules.ts` holds the geometric checks for the glitches people find by eye (owner
decision of 2026-12-15), measured in the page and judged in Node like the layout rules (unit
tests in `support/glitch-rules.test.ts`):

| Rule               | What it reports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scroll-in-scroll` | An element that scrolls on an axis inside a scroll container (`overflow: auto` or `scroll`) on the same axis, whether or not that container has something to scroll now, or inside the page while the page scrolls. Also a visually hidden text placed against a box past its scrolling ancestor: once that content is long, it makes the page scroll. Allowed where an element on the way says why: `data-scroll-nested="<reason>"` (the code editor, a panel's body), and for a list in a layer over the page (a popup, a dialog) that keeps its scrolling to itself (`overscroll-behavior: contain`). |
| `ring-partial`     | A focused field whose ring does not go round the field: a bordered box a little larger than the ringed element (the ring on the input, the frame on its wrapper), or an icon beside it in the same row.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `double-frame`     | A button or chip alone in a framed box only a little larger than itself (at most 16 px on each side), with uneven room (more than 3 px apart) or a frame of its own.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `overlap`          | Two visible in-flow siblings (controls, texts, pictures) on top of each other by more than 2 px both ways.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `text-clipped`     | Text cut by its own box (`overflow: hidden` or `clip`) without `text-overflow: ellipsis`, or cut at the bottom without a line clamp.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `outside-frame`    | An element drawn past (or cut by) its dialog, a popup (menu, listbox, popover, dialog) cut by a box that clips, or a popup past the viewport.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pane-too-tall`    | A framed pane, popover, dialog or section at least 200 px high whose lowest 40 % (and at least 120 px) are empty, unless it says it fills: `data-layout-fill="<reason>"`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `edge-misaligned`  | A box's text and the controls above or below it start 2 px or more, but less than 24 px, apart (a ghost button's label indented against the text over it).                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `stray-close`      | A "Close" below a dialog's or pane's title row: the X belongs in the title, footers hold real actions (owner decision of 2026-12-04).                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `controls-wrap`    | At 768 px and wider: two to four buttons of a group broken over lines, or a short button label on two lines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

`glitch-rules.spec.ts` runs them on every page of the sweep's list and on the opened states of
`support/glitch-states.ts` (the dashboard Add pane, the graph canvas and its "Most important
nodes" pane, the command palette), at 360, 390, 900, 1280, 1500 and 2560 px, light and dark; 360
and 390 px in a test of their own per page and state, in the phone context described above. On each
page it also opens the menus, pickers, popovers and disclosures of the main area (on Start those
of the shell too), up to six, one by one at 360 and 1280 px, and checks each in both themes. The
focus rings are measured in the light theme. Help tips are left out: whether one shows depends on
what the owner account, shared by the guard specs' workers, has seen before, so a page would differ
from run to run.

The pages hold the guard seed and nothing else (see "Guard server" below). Beyond that, the rules
are written so that the amount of data does not decide a finding: a scroll inside scroll
counts against its scroll container whether or not the container has something to scroll now, and
when the page itself scrolls because a hidden text escapes its scroller, the finding is that text
(the cause), not the scroller that happens to overflow. The triggers of a page are collected once,
before any opens, and opened by a key (where they sit and their name without the rows' own names),
one per key, so a list of row menus is one trigger and the same ones open in every run.

What the rules do not see: shadow DOM is not entered, and a box under `transform: scale` is taken
as drawn (its scaled size). The states that need the test plugin ("graph canvas", "graph most
important nodes") are skipped without `KALZIT_E2E_PLUGIN_BINARY`.

Every test is tagged `@glitch`. The full suite runs all of them (`--grep @glitch` runs only
these); the fast gate runs the `@smoke` subset: Start, a dashboard, general settings, account, the
Add pane and "Most important nodes". The list `glitch-rules.known.json` is the ratchet, as above;
its reasons name the finding (`GS-<n>`) in `docs/quality/ui/glitch-sweep-2026-12-15.md`.

### Phone rules

On a phone (360 and 390 px, phone context) the glitch walk also checks the phone rules of
`support/layout-rules.ts` (audit of 18 Dec 2026, `docs/quality/ui/mobile-2026-12/findings.md`),
in the light theme, on every page and every opened state. They need no marks: `measurePhone` looks
at the whole page.

| Rule              | What it reports                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page-overflow-x` | The document or the main area scrolls sideways (naming what sets the page's width), or an element reaches past the window's side with no box around it that clips it. Blocking (`BLOCKING_RULES`): no known entries. |
| `tabs-cut`        | A row of tabs (`role="tablist"`, `.tabs`) or a segmented control whose content is wider than its box, or with an item cut by its edge or the window's.                                                               |
| `tap-target`      | A visible control under 44 x 44 px but not under 24 px (a check box or radio with its label). Links in running text and controls inside a data grid are left out.                                                    |
| `tap-target-tiny` | The same, under 24 px in either direction: hard to hit at all (WCAG 2.5.8), a rule of its own so a control that shrinks further is a new finding.                                                                    |
| `field-zoom`      | A text field, select or editable box with text under 16 px: iOS Safari zooms in when it gets focus.                                                                                                                  |
| `table-sideways`  | A table wider than the box that clips or scrolls it (or the window), unless it is a data grid (`[data-grid]`, `role="grid"`), which keeps its columns and scrolls sideways.                                          |

Their list, `phone-rules.known.json`, is keyed by rule and element, not by page: one entry per
control for the whole UI (an element with a class is named by its own `tag.class`, so one kit
control on a hundred pages is one entry and a fix in the kit clears it everywhere). A violation
whose rule and element are not listed fails the test of any page that shows it. Each entry names
the page and width where it was seen when it was listed, its witness; that page's test fails once
the entry is no longer seen there, so the list only shrinks (`ratchetByElement`). `page-overflow-x`
is the exception (`PAGE_KEYED_RULES`): its entries stay keyed by page and width, named by what
widens the page, so one listed page lets no other page overflow. The reasons name
the audit's finding (`M-<n>`). The glitch walk's message holds both lists' lines; the reseed takes
each list's rules:

```sh
node e2e/tools/reseed-known.mjs run.json e2e/glitch-rules.known.json "seed ..." \
  --skip-rules=page-overflow-x,tabs-cut,tap-target,tap-target-tiny,field-zoom,table-sideways
node e2e/tools/reseed-known.mjs run.json e2e/phone-rules.known.json "seed ..." --by-element \
  --rules=page-overflow-x,tabs-cut,tap-target,tap-target-tiny,field-zoom,table-sideways
```

Both lists, and the breakpoint baseline below, may only shrink against main as well: a unit test
reads main's copy (`git show`, `origin/main` or the commit CI pins in `KALZIT_KIT_BASE`, as the kit
baseline does) and fails when the total or a rule's count is higher here. Removing entries is
always allowed. The glitch list is compared from main's first phone list on (before it the walk
ran at other widths).

The phone breakpoint has one spelling, `(width < 48rem)` (and `(width >= 48rem)` for the rest,
decision D9); `src/styles/breakpoints.test.ts` holds the other spellings that stood in the source
on 18 Dec as a baseline that only shrinks (`npm run breakpoints:baseline` after a rewrite).

A full sweep with pictures writes every finding and a screenshot with the found elements outlined
(`<kz-ci>` is the local CI folder outside the repository; the findings file names screenshots by
that placeholder):

```sh
KALZIT_GLITCH_SWEEP=<kz-ci>/glitch-sweep npx playwright test \
  -c e2e/playwright.config.ts --project chromium --grep @glitch
node e2e/tools/glitch-sweep-report.mjs <kz-ci>/glitch-sweep \
  ../docs/quality/ui/glitch-sweep-2026-12-15.md e2e/glitch-rules.known.json 2026-12-15
```

## Guard server

The specs with a known list (`glitch-rules`, `focus-rings`, `frames`, `layout-rules`,
`stale-chunk`; the guard specs) measure on a server of their own, so their lists hold the same in
the fast gate, in the full suite and in a run of the guard specs alone. On the run's server every
other spec adds what it needs as it goes (plugins and trusted keys, alert rules and their
history, sources, dashboards in the trash, members), and those are shared: a page there holds
whatever ran before it, so a list seeded in one kind of run failed in another (the full suite on
main of 2026-12-15 with #691).

- `global-setup-guarded.ts` (the global setup of `playwright.config.ts`) starts the run's server
  and, beside it, the guard server: the same binary and settings, a folder, data directory and
  fixtures of its own below the run folder (`global-setup.ts`, `startGuardServer`; its log is
  `server-guard.log`).
- `guard.setup.ts`, in the setup project beside the first run, seeds it once and in order: the
  owner (the same account and organization name as on the run's server), the route seed's world
  and records (`support/routeSeed.ts`), an alert rule that fires on the dashboard's panel, one
  without data, a dashboard in the trash, the layout rules' team, and the test plugin with its
  trusted key, source and graph dashboard when `KALZIT_E2E_PLUGIN_BINARY` names it (CI always
  builds it; locally build `plugin-api/test-plugin` as well, or the plugin pages show no plugin and
  their entries count as fixed). Server-wide values are pinned there: public sharing on, and the
  shortest rule interval at 10 s, so the setup waits until every rule was evaluated and holds the
  state it keeps (firing, no data, OK) before the guard specs start. Names have no random suffix
  (`KALZIT_E2E_STABLE_NAMES`), so they are the same in every run.
- A guard spec says `test.use({ guardServer: true })`. That worker option gives its tests workers
  of their own and the seed's `world`; for each of its tests the fixture `guardEnv` points the e2e
  variables (`KALZIT_E2E_URL`, `KALZIT_E2E_RUN`, the fixture folders) at the guard server
  (`support/guard-server.ts`) and puts them back when the test ends, since Playwright hands what a
  setup project's worker leaves in the environment to the workers started after it. The guard
  specs only open and read; anything a new guard spec has to make belongs in `guard.setup.ts`.

When a list changes because the seed changed, reseed it from a run of the guard specs as below;
a run of the guard specs alone and the full suite give the same list.

## Stale chunks

`stale-chunk.spec.ts` (`@smoke`) opens a page, then answers 404 for every file under `/assets/`
the page has not loaded (what a release does to a tab opened before it), and follows a link to a
page in another part. Within 10 s the page shows the new page (a reload loads the new build: from
the first new document on, every file is there again) or a message with a way out; never an empty
`main`, never the old page frozen. Each case also has to meet a missing file, or it proves
nothing. A case that does not hold yet is listed in `stale-chunk.known.json` with its reason; it
must then still fail, and once it holds the test fails until the entry is removed.

## Glitch sentinels

`support/glitches.ts` and the `glitches` fixture in `support/test.ts` watch every test, without
changes to the specs. A probe in every document (an init script) records:

| Category            | What counts                                                                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layout-shift`      | Layout shifts without recent input, summed per session as CLS does; a session over 0.1                                                                                                                                  |
| `long-frame`        | An animation frame of 250 ms or more (Chromium's long-animation-frame entries); frames whose scripts all lack an address are the test's own (axe, an evaluate: the CSP runs no such script of the app) and are left out |
| `focus-lost`        | Focus that left a dialog, menu or popup (or went with it) and is on `<body>` 100 ms later; a click outside on something that takes no focus does not count                                                              |
| `scroll-jump`       | A scroll of 200 px or more with no input and no route change in the second before and no input in the 500 ms after (Playwright scrolls an element into view, then clicks)                                               |
| `error-toast`       | An error toast                                                                                                                                                                                                          |
| `duplicate-request` | The same POST, PUT, PATCH or DELETE (address and body) twice within one second in one document of a page (a route change inside the app stays in it); POSTs to `READ_ONLY_POST_ROUTES` are left out                     |
| `chunk-load-failed` | A file of the app the server did not find (404 under `/assets/`), Vite's `vite:preloadError`, or a rejected import ("dynamically imported module", "Unable to preload"); gates from the start                           |
| `blank-main`        | `main` (or the body, on pages without one) without visible text or a picture 4 s after a navigation (a new document or a route change); reports only until calibrated                                                   |

The thresholds are fixed (`THRESHOLDS`), far from what a healthy page does, so a busy machine does
not change the verdict. Records go to the runner as they happen and are read once more from the
open pages at the end of the test (a record of a document already gone may be lost; that only
ever hides a finding).

A test that causes a finding on purpose declares it, with a reason:

```ts
test("a conflict shows an error", async ({ page, glitches }) => {
  glitches.allow("error-toast", /changed meanwhile/, "the test provokes the conflict");
  // ...
});
```

The reason is required, and a pattern that matches any finding is refused (the empty text, `/./`,
`/\S/`, the category name: it would allow every finding of the category). A declaration that
matches nothing shows in the report, so it goes once its glitch is gone.

Contexts a test opens with `browser.newContext()` are watched after `await glitches.watch(context)`;
`pageAs` does that for its own.

### Report and gating

Every run writes `glitches.json` and `glitches.md` into its output folder (`e2e/.output`, or
`KALZIT_E2E_OUTPUT`) and prints one line with the counts. The report marks findings listed in
`KNOWN_GLITCHES` (`support/glitch-policy.ts`) with their id and the rest as new, and lists the known
findings the run did not show (fixed, or a page the run did not visit) and the declarations that
matched nothing. Each test counts once, also when it ran again.

All categories but `chunk-load-failed` report only (a consistent build never misses one of its own files, so that one gates from the start; `stale-chunk.spec.ts` declares what it provokes). `GATING` in `support/glitch-policy.ts` switches a category to failing
the test that causes a new finding; a unit test allows that only once the category has no known
findings left. So: fix the known findings of a category, remove their entries, then switch it on.
A category in `UNCALIBRATED` may not gate at all: `long-frame` stays there until its threshold is
calibrated on the CI machines (SEN-11 in `docs/quality/ui/sentinels.md`).

`KALZIT_E2E_SENTINELS=off` turns the sentinels off, to measure what they cost. The `budget` project
runs without them (`use: { sentinels: false }`), so the probe does not change what the timing
budgets measure.

### Adding a sentinel

1. Record it in the probe (`probe` in `support/glitches.ts`, which runs in the page from its text:
   no imports) as a new record type, with what it concerns already named.
2. Judge it in `findGlitches`, with a stable key (category, route without ids, what it concerns)
   and a category in `CATEGORIES`, `GATING` off.
3. Write unit tests: the judging with records, the probe with jsdom where it can.
