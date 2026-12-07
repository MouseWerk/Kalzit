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

`layout-rules.spec.ts` runs them on every main page (`support/pages.ts`) and on an organization
and a team page, at 360, 768, 1280 and 2560 px, in the light and the dark theme, and once more with
the first menu of the header's actions open. It measures once the page holds still (two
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
| `duplicate-request` | The same POST, PUT, PATCH or DELETE (address and body) twice within one page's document within one second (a document starts with a navigation request of the main frame; a route change inside the app stays in it); POSTs to the read-only routes in `READ_ONLY_POST_ROUTES` are left out |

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

All categories report only. `GATING` in `support/glitch-policy.ts` switches a category to failing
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
