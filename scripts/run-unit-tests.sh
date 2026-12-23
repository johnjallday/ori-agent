#!/usr/bin/env bash
# Capture once, report once. The existing runner owns/cleans test sandboxes;
# this wrapper owns a separate, newly allocated evidence directory.
set -euo pipefail
if [[ $# -ne 0 ]]; then
  printf 'Usage: ./scripts/run-unit-tests.sh (RUNNER_OS=macOS selects platform scope; ORI_UNIT_SHARD + ORI_UNIT_SHARD_COUNT partition Linux; ORI_UNIT_TEST_PARALLEL caps packages run at once; ORI_UNIT_TEST_CACHE=1 lets unchanged packages come back from Go'"'"'s test cache; ORI_UNIT_RACE=0 drops the race detector, macOS platform scope only; ORI_UNIT_RACE_SKIP names packages compiled without race instrumentation, local full scope only; ORI_UNIT_TRIMPATH=1 compiles with -trimpath so checkouts share Go'"'"'s build cache, local full scope only)\n' >&2
  exit 2
fi
if [[ -n "${ORI_UNIT_SHARD:-}${ORI_UNIT_SHARD_COUNT:-}" ]]; then
  if [[ "${RUNNER_OS:-}" == macOS || ! "${ORI_UNIT_SHARD:-}" =~ ^[1-9][0-9]*$ || ! "${ORI_UNIT_SHARD_COUNT:-}" =~ ^[1-9][0-9]*$ ]]; then
    printf 'Sharding requires both positive shard settings and full (non-macOS) scope\n' >&2
    exit 2
  fi
fi
# Unset keeps Go's default (one package per CPU), which CI uses; ci-local sets it.
if [[ -n "${ORI_UNIT_TEST_PARALLEL:-}" && ! "${ORI_UNIT_TEST_PARALLEL}" =~ ^[1-9][0-9]*$ ]]; then
  printf 'ORI_UNIT_TEST_PARALLEL must be a positive number of packages\n' >&2
  exit 2
fi
# Unset or 0 reruns every package (-count=1), which CI needs so flakes surface;
# ci-local sets 1 so packages whose inputs did not change are served from Go's
# test cache instead of running again.
if [[ -n "${ORI_UNIT_TEST_CACHE:-}" && ! "${ORI_UNIT_TEST_CACHE}" =~ ^[01]$ ]]; then
  printf 'ORI_UNIT_TEST_CACHE must be 0 or 1\n' >&2
  exit 2
fi
if [[ -n "${ORI_UNIT_SHARD:-}" && "${ORI_UNIT_TEST_CACHE:-0}" == 1 ]]; then
  printf 'Shards require a fresh test run\n' >&2
  exit 2
fi
# Unset or 1 runs every package under the race detector. 0 drops it, and only
# the macOS platform leg may ask for that: the Ubuntu shards are the race gate
# for every package (the platform packages included), and their coverage merge
# checks those exact flags. CI sets 0 on macOS for pull requests, where the race
# detector costs most of the leg's wall clock and finds nothing platform-specific
# that Ubuntu does not; pushes to dev keep it.
if [[ -n "${ORI_UNIT_RACE:-}" && ! "${ORI_UNIT_RACE}" =~ ^[01]$ ]]; then
  printf 'ORI_UNIT_RACE must be 0 or 1\n' >&2
  exit 2
fi
if [[ "${ORI_UNIT_RACE:-1}" == 0 && "${RUNNER_OS:-}" != macOS ]]; then
  printf 'ORI_UNIT_RACE=0 is only for the macOS platform leg (RUNNER_OS=macOS); the full and sharded scopes are the race gate\n' >&2
  exit 2
fi
# Space-separated package patterns compiled without race instrumentation;
# every other package keeps it. Only the local full scope may ask (ci-local
# names the patterns and says why): the hosted legs instrument every package,
# and the Ubuntu coverage merge checks their exact flags.
race_skip=()
if [[ -n "${ORI_UNIT_RACE_SKIP:-}" ]]; then
  if [[ -n "${ORI_UNIT_SHARD:-}" || "${RUNNER_OS:-}" == macOS ]]; then
    printf 'ORI_UNIT_RACE_SKIP is only for the local full scope; the hosted legs instrument every package\n' >&2
    exit 2
  fi
  IFS=' ' read -r -a race_skip <<< "$ORI_UNIT_RACE_SKIP"
  for pattern in ${race_skip[@]+"${race_skip[@]}"}; do
    if [[ ! "$pattern" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]]; then
      printf 'ORI_UNIT_RACE_SKIP must be space-separated package patterns\n' >&2
      exit 2
    fi
  done
fi
# ORI_UNIT_TRIMPATH=1 compiles with -trimpath: a package's directory stays out
# of what is compiled, so checkouts holding the same code share Go's build
# cache. Only the local full scope may ask: a hosted runner builds in the same
# directory every time, and the Ubuntu coverage merge checks its exact flags.
if [[ ! "${ORI_UNIT_TRIMPATH:-0}" =~ ^[01]$ ]]; then
  printf 'ORI_UNIT_TRIMPATH must be 0 or 1\n' >&2
  exit 2
fi
if [[ "${ORI_UNIT_TRIMPATH:-0}" == 1 && ( -n "${ORI_UNIT_SHARD:-}" || "${RUNNER_OS:-}" == macOS ) ]]; then
  printf 'ORI_UNIT_TRIMPATH=1 is only for the local full scope; the hosted legs keep their own flags\n' >&2
  exit 2
fi
script_dir="$(cd "$(dirname "$0")" && pwd -P)"
cd "$script_dir/.."
# wt creates linked checkouts on <type>/<name> branches. A gitfile alone
# could also be a submodule or a checkout with a separate Git directory.
is_feature_worktree() {
  [[ -f .git && -f "$(git rev-parse --git-path commondir)" &&
     "$(git symbolic-ref --quiet HEAD)" == refs/heads/*/* ]]
}

parent="${ORI_UNIT_ARTIFACT_PARENT:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}}"
if [[ -z "${ORI_UNIT_ARTIFACT_PARENT:-}${RUNNER_TEMP:-}" &&
      "${CI:-false}" == false && "${GITHUB_ACTIONS:-false}" == false ]] && is_feature_worktree; then
  # Keep reports until this worktree is removed, never in a sibling's tree.
  parent="$PWD/.tmp/unit-reports"
  if [[ -L .tmp || -L "$parent" ]]; then
    printf 'Refusing symlink in worktree unit report path: %s\n' "$parent" >&2
    exit 2
  fi
  (umask 077; mkdir -p "$parent")
fi
parent="$(cd "$parent" && pwd -P)"
case "$parent" in
  /|*$'\n'*|*$'\r'*) printf 'Unsafe unit artifact parent\n' >&2; exit 2 ;;
esac
artifacts="$(mktemp -d "$parent/ori-unit.XXXXXX")"
chmod 700 "$artifacts"
printf 'Unit artifacts: %q\n' "$artifacts"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'artifact-dir=%s\n' "$artifacts" >> "$GITHUB_OUTPUT"
fi
child=""
reporter="$artifacts/testtiming"
scope="not selected"
package_count=0
reporter_build_seconds="not completed"
test_command_seconds="not run"

finish() {
  local test_status="$1" report_status=1 output_status="${2:-0}"
  if [[ -x "$reporter" && -f "$artifacts/events.json" ]]; then
    local order=""
    if [[ "${ORI_CI_LOCAL_UNIT_SANDBOX:-0}" == 1 ]]; then order="$artifacts/run-order.txt"; fi
    if "$reporter" ${order:+-local-order="$order"} < "$artifacts/events.json" > "$artifacts/summary.md" 2> "$artifacts/diagnostics.txt"; then
      report_status=0
    else
      report_status=$?
    fi
    # Reporter output is escaped; raw test/compile output is never echoed.
    cat "$artifacts/diagnostics.txt" || output_status=1
    if [[ -s "$artifacts/stderr.txt" ]]; then
      "$reporter" -stderr < "$artifacts/stderr.txt" || output_status=1
    fi
  else
    printf '## Unit tests did not complete\n\nSetup/capture exited %s. See raw artifacts.\n' "$test_status" > "$artifacts/summary.md" || output_status=1
  fi
  printf '\nSelection: %s (%s packages). Full-suite coverage comes from Ubuntu; macOS runs only the platform subset, without coverage instrumentation.\n' "$scope" "$package_count" >> "$artifacts/summary.md" || output_status=1
  printf '\nWall clocks: reporter build %s s; test command %s s (includes compilation). Setup/cache/save and whole job are timed by Actions step/job timers; package durations overlap.\n' "$reporter_build_seconds" "$test_command_seconds" >> "$artifacts/summary.md" || output_status=1
  printf '\nTest command exit status: %s. Reporter exit status: %s. Diagnostic/output status: %s.\n' "$test_status" "$report_status" "$output_status" >> "$artifacts/summary.md" || output_status=1
  cat "$artifacts/summary.md" || output_status=1
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    cat "$artifacts/summary.md" >> "$GITHUB_STEP_SUMMARY" || output_status=1
  fi
  if [[ "$test_status" -ne 0 ]]; then return "$test_status"; fi
  if [[ "$report_status" -ne 0 ]]; then return "$report_status"; fi
  return "$output_status"
}

cancel() {
  local status="$1"
  trap '' INT TERM
  if [[ -n "$child" ]]; then
    # Monitor mode below creates this exact owned process group; terminate
    # the runner, go command and test descendants together, never by name.
    kill -TERM -- "-$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
    child=""
  fi
  finish "$status" || true
  exit "$status"
}
trap 'cancel 130' INT
trap 'cancel 143' TERM

run_owned() {
  local status=0
  set -m
  "$script_dir/run-test-command.sh" "$@" &
  child=$!
  wait "$child" || status=$?
  child=""
  set +m
  return "$status"
}

# Keep the reporter's cold build inside the same local package allocation.
# No override leaves hosted builds at Go's default width.
start=$SECONDS
if run_owned go build -o "$reporter" ${ORI_UNIT_TEST_PARALLEL:+-p="$ORI_UNIT_TEST_PARALLEL"} ./scripts/testtiming > "$artifacts/reporter-build.log" 2>&1; then
  reporter_build_seconds="$((SECONDS-start))"
  printf 'reporter_build_seconds=%s\n' "$reporter_build_seconds" > "$artifacts/metadata.txt"
else
  status=$?
  finish "$status"
  exit "$status"
fi
scope=full
selection=""
if [[ "${RUNNER_OS:-}" == macOS ]]; then scope=platform; selection=--platform; fi
if "$script_dir/list-unit-packages.sh" ${selection:+"$selection"} > "$artifacts/all-packages.txt" 2> "$artifacts/stderr.txt"; then
  if [[ -n "${ORI_UNIT_SHARD:-}" ]]; then
    scope="shard-${ORI_UNIT_SHARD}-of-${ORI_UNIT_SHARD_COUNT}"
    if python3 "$script_dir/unit-shards.py" select --shard "$ORI_UNIT_SHARD" --count "$ORI_UNIT_SHARD_COUNT" < "$artifacts/all-packages.txt" > "$artifacts/packages.txt" 2>> "$artifacts/stderr.txt"; then
      :
    else
      status=$?
      finish "$status"
      exit "$status"
    fi
  else
    cp "$artifacts/all-packages.txt" "$artifacts/packages.txt"
  fi
else
  status=$?
  finish "$status"
  exit "$status"
fi
packages=()
while IFS= read -r package; do
  [[ -n "$package" ]] && packages+=("$package")
done < "$artifacts/packages.txt"
package_count=${#packages[@]}
if [[ "$package_count" -eq 0 ]]; then
  printf 'Unit package selection was empty\n' >> "$artifacts/stderr.txt"
  finish 2
  exit 2
fi
# The selection stays as listed; the run order puts the heaviest package first.
# go test starts its list in order under -p, and the package that decides the
# wall clock used to queue behind a hundred quick ones.
if python3 "$script_dir/unit-shards.py" order < "$artifacts/packages.txt" > "$artifacts/run-order.txt" 2>> "$artifacts/stderr.txt"; then
  packages=()
  while IFS= read -r package; do
    [[ -n "$package" ]] && packages+=("$package")
  done < "$artifacts/run-order.txt"
else
  status=$?
  finish "$status"
  exit "$status"
fi
# Coverage is merged from the Ubuntu shards only (unit-shards.py checks these
# exact flags there). The platform leg's profile was never consumed, and atomic
# counters cost it ~40% of its race-mode wall clock, so it runs without them.
flags=(-json -short)
if [[ "${ORI_UNIT_RACE:-1}" == 1 ]]; then
  flags+=(-race)
  # go test hands a package its own -gcflags after -race, and the compiler
  # keeps the last value it is given.
  for pattern in ${race_skip[@]+"${race_skip[@]}"}; do
    flags+=("-gcflags=$pattern=-race=false")
  done
fi
flags+=(-timeout 30m)
if [[ "${ORI_UNIT_TEST_CACHE:-0}" != 1 ]]; then
  flags+=(-count=1)
fi
if [[ "$scope" != platform ]]; then
  flags+=(-covermode=atomic)
fi
# Unset keeps Go's default package parallelism (CI); ci-local caps it.
if [[ -n "${ORI_UNIT_TEST_PARALLEL:-}" ]]; then
  flags+=(-p "$ORI_UNIT_TEST_PARALLEL")
fi
if [[ "${ORI_UNIT_TRIMPATH:-0}" == 1 ]]; then
  flags+=(-trimpath)
fi
{
  printf 'scope=%s\nrevision=%s\n' "$scope" "$(git rev-parse HEAD)"
  go version
  printf 'flags=%s\n' "${flags[*]}"
} >> "$artifacts/metadata.txt"
# The per-run profile path stays out of the recorded flag identity above.
test_args=("${flags[@]}")
if [[ "$scope" != platform ]]; then
  test_args+=(-coverprofile="$artifacts/coverage.txt")
fi
start=$SECONDS
test_status=0
# Capture inside the owned runner so its cleanup messages cannot corrupt JSON.
# No pipeline, tee, report failure or shell exit can replace the test status.
run_owned bash -c '
  artifacts=$1
  shift
  exec go test "$@" > "$artifacts/events.json" 2> "$artifacts/stderr.txt"
' unit-capture "$artifacts" "${test_args[@]}" "${packages[@]}" || test_status=$?
metadata_status=0
test_command_seconds="$((SECONDS-start))"
printf 'test_command_seconds=%s\ntest_exit=%s\n' "$test_command_seconds" "$test_status" >> "$artifacts/metadata.txt" || metadata_status=1
finish "$test_status" "$metadata_status"
if [[ -n "${ORI_UNIT_SHARD:-}" ]]; then
  # Only a successful fresh shard can supply the required result artifact.
  python3 "$script_dir/unit-shards.py" record --directory "$artifacts" > "$artifacts/results.txt"
fi
