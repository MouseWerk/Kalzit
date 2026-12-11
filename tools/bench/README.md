# Graph benchmarks

The measuring base of 0.8.7 "Größe und Tempo für Graphen" (docs/PLAN.md, section 15, and the
dataset of section 11): how fast Kalzit builds, computes and draws large graphs, held to a
baseline so that a change that makes it slower fails.

## The dataset

100,000 nodes and 500,000 edges from seed 1: four labels, a name and a score per node; 85 % of
the edges within groups of 50 nodes (communities), the rest anywhere, each with a timestamp and a
weight. One generator in two languages, step for step the same:
`ui/src/panels/graph/test/generate.ts` (`generateGraph`, `SECTION_11`) and
`server/benches/graph/dataset.rs`. Both pin the same fingerprint of the graph
(`generate.test.ts`, and the server benchmark checks it before it measures), so a change to one
generator without the other fails.

## What is measured

| Id | What |
|---|---|
| `server/result/build/{10k,100k}` | building a graph answer from a source's nodes and edges (`GraphBuilder`, shared by Neo4j, Memgraph, TigerGraph); 10k is the default node limit |
| `server/result/json/100k` | writing the whole answer as the JSON the client receives (what streaming will replace) |
| `server/algorithms/*` | the graph algorithm steps on the Kalzit server (`algo::apply_owned`, on the graph the query route hands over; `pagerank-borrowed` with `algo::apply` on a borrowed graph), on all 100k nodes, the costly ones on the part their limits allow (betweenness and closeness 5k, similarity and link prediction 20k) |
| `server/summary/merge-by-label/100k` | the summarizing step that exists today (`mergeNodes` by label) |
| `ui/graph/first-draw/{5k,20k}` | the network panel, 5,000 (default) or 20,000 (most) of the 100,000 nodes: render call to the first frame that shows them (Sigma, WebGL) |
| `ui/graph/settled/{5k,20k}` | render call to the frame that shows the force layout's result (layout in its worker) |
| `ui/graph/force-iteration/{5k,20k}` | one iteration of the force layout on the drawn nodes |

Server: criterion, ten samples per benchmark (one iteration each for the long ones); UI:
Playwright in Chromium, five fresh pages per case. The median counts.

## Run

```sh
# Server (release build; CARGO_TARGET_DIR as usual)
cargo bench -p kalzit --bench graph                 # all; `-- pagerank` some, `-- --test` each once
# UI (builds the benchmark pages, serves them on 127.0.0.1:4318)
cd ui && npx playwright test -c e2e/bench.config.ts graph.bench.ts
# Compare with the baseline (exits 1 on a regression)
node tools/bench/compare.mjs --criterion "$CARGO_TARGET_DIR/criterion" --ui ui/e2e/.output/bench/graph.json
# In the local CI: after the legs, alone on the machine
tools/local-ci/run.sh --ref origin/main --only bench      # only the benchmarks; no status (--only)
tools/local-ci/run.sh --ref origin/main --full --bench    # the full suite, then the benchmarks (status local/bench)
```

## On the graphics card

Playwright's headless Chromium draws WebGL in software (SwiftShader): the same on every machine,
so the baseline and the regression check use it, and it is the slowest case. What people see is
measured apart, by hand, on a machine with a graphics card:

```sh
cd ui && KALZIT_BENCH_GPU=1 npx playwright test -c e2e/bench.config.ts graph.bench.ts
```

This runs full Chromium (`channel: "chromium"`) and measures only the first draw:
`ui/graph-gpu/first-draw/{5k,20k}` warm (pages in one browser after a first page that compiled
the renderer's shaders) and `ui/graph-gpu/first-draw-cold/{5k,20k}` (the first page of a fresh
browser, shaders compiled anew; the graphics driver may still keep compiled shaders of its own).
The results go to `ui/e2e/.output/bench/graph-gpu.json`, never into the comparison; a run whose
browser still draws in software stops. The 0.8.7 goal of 20,000 nodes drawn in under a second
applies to the warm first draw in this mode.

## Regressions and the baseline

`baseline.json` holds one median per benchmark and platform (`windows`, `linux`), measured on
the machine the local CI runs on (Windows and WSL); numbers from another machine are not
comparable. A benchmark fails when its median is more than 20 % (`threshold`) above the
baseline and more than the noise floor (`floorMs`, the longest matching id prefix: 3 ms on the
server and for the force layout's iterations, 34 ms, two frames, for what the browser draws)
slower. A benchmark of the baseline that did not run fails too. `targets` are the plan's
goals (20,000 nodes drawn in under a second): shown in the comparison, never failing.

A change that is meant to change the speed updates the baseline in the same pull request, from a
run of the local CI's benchmark phase on both platforms:

```sh
node tools/bench/compare.mjs --platform windows --criterion <target>/criterion --ui <graph.json> --update
```

Noise: the medians of ten (server) and five (UI) samples, nothing else running (the benchmark
phase waits for both legs and runs one platform after the other), and the threshold and floor
above. A failed benchmark job reruns once to diagnose, like every job; it stays failed.

Changes of meaning: since #590 `server/algorithms/*` measure a step on the graph the query route
hands over (`algo::apply_owned`) instead of on a borrowed graph with its copy; the borrowed way is
`server/algorithms/pagerank-borrowed/100k`. The Windows numbers of #590 come from a loaded
machine (betweenness and closeness kept their earlier values); the Linux numbers of
`server/algorithms/*` still describe the old meaning and need a rebaseline from the local CI's
benchmark phase.
