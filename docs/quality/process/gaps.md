# Process gaps: comparison with large engineering organisations, 2026-12-12

How Kalzit's way of working (`docs/process.md`, `tools/local-ci`) compares with the practice of
large engineering organisations. A list of findings only: nothing is changed here. The owner
decides per finding; each one is then marked planned (with the release), fixed (with the commit)
or not fixed (with the reason).

Kalzit already does much of what such teams do: a pull request and a review for every change, a
protected `main`, the same gate on Windows and Linux, no retries into green, boards before UI work,
two security reviews after each milestone release and findings files like this one.

## Summary

| Id | Gap | Severity | Status |
|---|---|---|---|
| PG-1 | Large pull requests | major | planned (0.8.8, working rule) |
| PG-2 | No feature flags; work waits for release tags | major | planned (0.8.8) |
| PG-3 | Every gate builds from scratch; no test selection | major | planned (after the 0.8.7 tag) |
| PG-4 | End-to-end tests share state across workers | major | planned (after the 0.8.7 tag) |
| PG-5 | Privacy and security rules checked in review, not designed in | major | planned (boards from now on) |
| PG-6 | No release candidate, no fixed release cadence | minor | not planned (owner 12 Dec) |
| PG-7 | CI runs on the owner's workstation | minor | planned (active hours and restart check now; own runner later) |
| PG-8 | No performance budgets per data source in CI | minor | planned (0.8.9) |
| PG-9 | No CODEOWNERS | polish | not planned (owner 12 Dec) |
| PG-10 | No written postmortems | polish | not planned (owner 12 Dec) |
| PG-11 | Releases unsigned, no SBOM | minor | not planned (owner 12 Dec) |
| PG-12 | Decisions live in one long CLAUDE.md and private notes | polish | not planned (owner 12 Dec) |

Owner decision 2026-12-12: PG-3 and PG-4 right after the 0.8.7 tag; PG-1 and PG-2 from 0.8.8;
PG-5 for every board from now on; PG-7 now; PG-8 in 0.8.9. PG-6 and PG-9 to PG-12 are not
planned for now.

## Findings

### PG-1 Large pull requests (major)

- Where: #602 (graph analysis and public sharing in one pull request).
- What: #602 needed nine review rounds and three gates. Each round re-read the whole change; each
  red gate cost about an hour. Large organisations keep most changes under about 200 changed
  lines and split features into a chain of small reviewed steps.
- Proposed fix: a working rule in `docs/process.md`: one concern per pull request, a soft limit of
  about 400 changed lines outside tests and generated files, larger features split by layer
  (server route, then UI, then sharing) with each step merged on its own. The review agent flags
  pull requests over the limit.

### PG-2 No feature flags; work waits for release tags (major)

- Where: #610, #611, #612, #613, #614, #615, #616, #617, #618 all say "merge after the 0.8.7 tag".
- What: finished or half-finished work sits on long-lived branches, collects merge conflicts and
  blocks nothing but itself. Large organisations merge to the trunk behind a flag that is off by
  default and switch it on when the release is due.
- Proposed fix: a small server-side flag registry (`features.<name>` in `kalzit.toml`, off by
  default, listed under Verwaltung > Betrieb for admins), read by server routes and the UI. New
  screens and routes land behind a flag; the release PR turns the flags of that release on and
  removes them one release later.

### PG-3 Every gate builds from scratch; no test selection (major)

- Where: `.github/workflows/ci.yml` (Swatinem/rust-cache), `tools/local-ci/gh-run.sh`.
- What: every gate runs on a new branch `local-ci/gh-<pr>-<time>`. GitHub caches are scoped to
  their branch; a new branch can read only the default branch's cache, and `main` has none
  (12 Dec: 28 caches, 10.6 GB, all on old gate branches). The slowest job, server tests on
  Windows, takes 57 minutes. Large organisations use remote build caches and run only the tests
  a change can affect.
- Proposed fix: a cache-warm workflow on `main` after each merge batch (build and save, no tests);
  a cleanup of gate-branch caches after their run; later, test selection by changed paths for the
  server test shards. Expected gate time about 20 to 25 minutes instead of about 55.

### PG-4 End-to-end tests share state across workers (major)

- Where: `ui/e2e`; gate run 48860252742 of #602.
- What: all workers use one server and one organisation. Explore opened the newest data source,
  which another worker had just created pointing at an unreachable port, and the console guard
  failed an unrelated test. #602 fixed the specs it found; the class of failure remains possible
  for any new spec. Large organisations make every test hermetic: its own data, no view of other
  tests.
- Proposed fix: one organisation per spec file (created in a fixture, deleted after), or at least a
  rule plus a lint check that specs open pages with explicit ids; a flaky-test report from
  `flaky.log` with an owner per entry.

### PG-5 Privacy and security rules checked in review, not designed in (major)

- Where: #602 review rounds 4 to 9 (public stream, status, notices, failure path).
- What: owner rule D2 ("public answers hold only what the panel shows") was found broken path by
  path in review. Large organisations write a threat model with the design: every route listed
  with who calls it, what it may return and how it fails.
- Proposed fix: boards that add or change routes reachable without sign-in carry a route table
  (route, caller, data returned, filters applied, failure behaviour); the builder adds one test
  per row; the review checks the table first.

### PG-6 No release candidate, no fixed release cadence (minor)

- What: a release is tagged once its whole scope has merged ("0.8.7 complete"). One late pull
  request holds back everything else. There is no candidate installed and used before the tag.
- Proposed fix: a release candidate tag (`v0.8.8-rc.1`) built by the release workflow and
  installed on a test system for a day before the release; a release train every two weeks,
  with unfinished work behind flags (PG-2).

### PG-7 CI runs on the owner's workstation (minor)

- What: local runs depend on the owner's PC; on 12 Dec a Windows Update restarted it at 04:22 and
  stopped all running work. Large organisations run CI on dedicated, monitored machines.
- Proposed fix: short term, Windows Update active hours over the night and a restart check in
  `main-watch.sh`; longer term, a small dedicated runner (Linux and Windows) for the local gate.

### PG-8 No performance budgets per data source in CI (minor)

- Where: #609 (Jira slowness, found by the owner as a user).
- What: Kalzit has benchmarks (`tools/bench`), but not per data source against recorded
  responses. Large organisations track latency budgets per path and fail a change that breaks
  them.
- Proposed fix: part of the 0.8.9 database and query performance work: recorded-response
  benchmarks per source (Jira, SQL, graph) with budgets in `tools/bench/baseline.json`.

### PG-9 No CODEOWNERS (polish)

- Proposed fix: `.github/CODEOWNERS` per area (server/sharing, datasources, ui/kit, e2e, CI), so
  review agents get the right brief per area and changes to sensitive areas are visible.

### PG-10 No written postmortems (polish)

- Proposed fix: a short blameless note in `docs/quality/incidents/` after incidents such as a
  security fix after release, a red main or lost CI time (cause, impact, what changes).

### PG-11 Releases unsigned, no SBOM (minor)

- What: Windows builds are unsigned (owner choice), there is no software bill of materials.
- Proposed fix: an SBOM (CycloneDX from `Cargo.lock` and `package-lock.json`) attached to each
  release; signing once the certificate is there (owner to-do).

### PG-12 Decisions live in one long CLAUDE.md and private notes (polish)

- Proposed fix: architecture and owner decisions as short numbered records in `docs/decisions/`
  (one per decision, date, context, decision), with `CLAUDE.md` keeping only working rules and
  links.
