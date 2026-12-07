# ResizeObserver: measuring element sizes without the "loop" error

Follow-ups found while fixing the "ResizeObserver loop" error on the panel editor (#460, released
with 0.8.2). File references are on `origin/main` at `441cd7f4`.

| Id | Severity | Status |
|---|---|---|
| RO-1 | major | not fixed, moves to 0.8.6 (UI polish) |
| RO-2 | minor | not fixed, moves to 0.8.6 (UI polish) |

## RO-1 useElementSize still commits inside the observer callback

- **Where:** `ui/src/panels/useElementSize.ts:52-80` (the shared observer calls `flushSync` for
  every real size change). Workarounds elsewhere: `ui/src/components/FloatingTooltip.tsx:118-128`
  (a tooltip is observed only from the next frame on) and
  `ui/src/features/datasources/editors/CodeMirrorEditor.tsx:185-187` (the editor is built in a
  layout effect so the observer's `flushSync` cannot run it).
- **Problem:** #460 removed only the trigger for a same-size report. For a real size change the
  callback still renders in `flushSync`, which first flushes React's pending passive effects. An
  unrelated state change waiting in those effects (data that arrived, a pane that mounts) commits
  in the same frame, can change other observed boxes, and the browser reports "ResizeObserver
  loop completed with undelivered notifications". Each new component that mounts at the wrong
  moment needs its own workaround, as the two above show.
- **Proposed fix:** one shared measuring approach that never commits unrelated state inside the
  observer callback (for example: record the sizes in the callback, render them with the next
  animation frame or with a store that only the measuring components read, and keep the
  before-paint behaviour only where a layout jump is visible), then remove the two workarounds.
  Add an e2e diagnostic that, when the loop error fires, records which observed boxes changed in
  that frame, so the next case names its cause instead of only the error.
- **Status:** not fixed; target 0.8.6 (UI polish release, PLAN section 15).

## RO-2 Missing unit tests for useElementSize

- **Where:** `ui/src/panels/useElementSize.ts` (tests next to it).
- **Problem:** the cases that caused or nearly caused the loop are not covered by unit tests: a
  change of the root font size only (rem-based sizes change, the pixel box may not), the same
  size reported again after the observed element was swapped for another, and a hidden element
  reported as 0 x 0 that comes back with a different size.
- **Proposed fix:** unit tests for these three cases with a fake ResizeObserver, asserting how
  many renders each report causes and which size the hook returns.
- **Status:** not fixed; target 0.8.6 (UI polish release, PLAN section 15).
