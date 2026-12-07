# Vitest: cold imports of the graph panels' code on the CI runners

Found while fixing the `viz.test.tsx` performance budget on Windows (#498). The figures come from
the timing lines its `beforeAll` writes (`preload: <what> in <ms> ms`), in gate run 47431603140
(#495 and #498 on `origin/main` at `9f4bfce5`).

| Id | Severity | Status |
|---|---|---|
| VCI-1 | major | not fixed, moves to 0.8.6 (polish) |

## VCI-1 The first import of the network panel's code takes seconds in a fresh CI worker

- **Where:** `ui/src/panels/viz.test.tsx`, the `beforeAll` of the "a dashboard with 50 panels"
  tests (the `network code` step: the panel's `preload()`, its import alone). Every test file
  that draws a graph panel for the first time in its worker pays the same import.
- **Problem:** the import of the network panel's code is about 20 to 70 times slower on the CI
  runners than locally, while drawing is not:

  | Step | Linux (CI) | Windows (CI) | Local (Windows) |
  |---|---|---|---|
  | network code | 5491 ms | 8322 ms | 122 to 311 ms |
  | map code | 378 ms | 611 ms | |
  | trace code | 546 ms | 766 ms | |
  | pieces (the time bar, its tip, the difference marks) | 477 ms | 706 ms | 10 to 47 ms |
  | each draw | under 250 ms | under 250 ms | 107 to 360 ms |

  Before #498 this import ran inside the first draw's 10 s wait, and on a busy Windows runner it
  ran past it. #498 awaits it on its own under the hook's 30 s limit, so the test no longer
  fails on it, but the time is still spent in every fresh worker and grows with the module graph.
- **Likely cause:** cold transforms of the Sigma and graphology module graph in a fresh worker.
  The network panel's first import reaches about 180 modules (Sigma, graphology and its
  libraries, the canvas, style rules, layouts); vitest transforms each one on first use and hands
  it to the worker over its connection to the transform server, and the CI runners keep no
  transform cache between runs, so every module is transformed cold on a runner that is busy
  with other workers at the same time. The map and trace panels reach far fewer modules and take
  a tenth of the time. Not yet measured: the split between transform, transfer and evaluation.
- **Proposed fix:** first measure the split on a runner (vitest's `--logHeapUsage` and
  `DEBUG=vite-node:*` timings, or `server.debug.dumpModules`), then one of:
  - warm the import once per worker in a setup file (`vitest.setup.ts`) or once per run in a
    `globalSetup` that transforms the graph panel's module graph before the tests start, so no
    test's own limit pays for it;
  - keep the transform cache between CI runs (vitest's cache directory, keyed on the lockfile
    and the sources), so only changed modules are transformed cold;
  - pre-bundle Sigma and graphology for the tests (`deps.optimizer.web.include`), so they are one
    module each instead of many.
- **Status:** not fixed; target 0.8.6 (polish release).
