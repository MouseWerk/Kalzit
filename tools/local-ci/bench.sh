#!/usr/bin/env bash
# The benchmark phase of the local CI (run.sh --bench, or --only bench): the graph benchmarks of
# tools/bench (server: cargo bench -p kalzit --bench graph; UI: the network panel in Chromium),
# held to tools/bench/baseline.json by tools/bench/compare.mjs. Never part of the fast gate.
#
# run.sh starts it after both legs have finished, first on Windows (Git Bash), then in WSL
# (wsl-leg.sh ... bench.sh), so no build or test of the other leg shares the machine while it
# measures. Its result goes to $LOGS/<platform>-bench.result like a leg's, the comparison to
# $LOGS/<platform>-bench.json.
#
#   bench.sh windows|linux
#
# Environment: LOGS, AREAS, SRC (see common.sh), CARGO_TARGET_DIR, KALZIT_CI_CACHE.

PLATFORM_NAME=${1:?bench.sh windows|linux}
LEG=$PLATFORM_NAME-bench
# The phase is its one job, whatever --only picked for the legs.
KALZIT_CI_ONLY=""
# shellcheck source=common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

export CARGO_TERM_COLOR=never RUSTFLAGS="-D warnings" CI=true TZ=UTC CARGO_INCREMENTAL=0
# The legs' build threads unless KALZIT_CI_BENCH_JOBS says otherwise.
export CARGO_BUILD_JOBS=${KALZIT_CI_BENCH_JOBS:-${KALZIT_CI_JOBS:-5}}
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
if ! command -v sccache > /dev/null && [ -x "$HOME/.cargo/bin/sccache.exe" ]; then
  export PATH="$PATH:$HOME/.cargo/bin"
fi
: "${CARGO_TARGET_DIR:?}" "${KALZIT_CI_CACHE:?}"
mkdir -p "$KALZIT_CI_CACHE"
export PLAYWRIGHT_BROWSERS_PATH="$KALZIT_CI_CACHE/playwright"
if [ "$PLATFORM_NAME" = windows ]; then
  export MSYS_NO_PATHCONV=1
  KALZIT_CI_SCCACHE_PORT=${KALZIT_CI_SCCACHE_PORT:-4227}
else
  KALZIT_CI_SCCACHE_PORT=${KALZIT_CI_SCCACHE_PORT:-4228}
fi
sccache_start

bench() {
  # Only this run's results count.
  rm -rf "$CARGO_TARGET_DIR/criterion"
  cargo bench --locked -p kalzit --bench graph
  ui_install
  local attempt deps=()
  # Linux needs the browser's system libraries too, as linux.sh installs them.
  [ "$PLATFORM_NAME" = linux ] && deps=(--with-deps)
  for attempt in 1 2 3; do
    (cd ui && npx playwright install "${deps[@]}" chromium) && break
    echo "installing Chromium failed (attempt $attempt of 3)" >&2
    [ "$attempt" -lt 3 ] || return 1
  done
  local out report=$LEG
  # The diagnostic rerun keeps the first run's comparison (common.sh sets KALZIT_CI_RERUN_PASS).
  [ "${KALZIT_CI_RERUN_PASS:-0}" = 1 ] && report=$LEG-rerun
  out="$(mktemp -d)"
  # The job runs in a subshell of its own (common.sh, run_attempt): gone when it ends, also on a
  # failure. Expanded now: the trap runs after this function returned, when its locals are gone.
  trap "rm -rf '$out'" EXIT
  (cd ui && KALZIT_E2E_OUTPUT="$(native "$out")" npx playwright test -c e2e/bench.config.ts graph.bench.ts)
  node tools/bench/compare.mjs --platform "$PLATFORM_NAME" \
    --criterion "$(native "$CARGO_TARGET_DIR/criterion")" \
    --ui "$(native "$out/bench/graph.json")" \
    --report "$(native "$LOGS/$report.json")"
}

job bench always -- bench
finish
