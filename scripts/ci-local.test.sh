#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The gosec pin in ci-local.sh must be the one CI's action is pinned to, or
# the local gate scans with a different analyzer set than the PR gate.
script_pin="$(sed -n 's/^GOSEC_VERSION="\([0-9.]*\)"$/\1/p' "$repo_root/scripts/ci-local.sh")"
ci_pin="$(grep -o 'pinned action/image: gosec [0-9.]*' "$repo_root/.github/workflows/ci.yml" | head -n1 | grep -o '[0-9.]*$')"
if [[ -z "$script_pin" || -z "$ci_pin" || "$script_pin" != "$ci_pin" ]]; then
  echo "gosec pin drift: scripts/ci-local.sh has '$script_pin', .github/workflows/ci.yml has '$ci_pin'" >&2
  exit 1
fi

# The README gate is selected from the paths the README scenes photograph.
# shellcheck source=scripts/ci-local.sh
source "$repo_root/scripts/ci-local.sh"
if ! ci_local_readme_needed "internal/web/static/js/modules/home.js"; then
  echo "a Home module change did not select the README gate" >&2
  exit 1
fi
if ! ci_local_readme_needed "docs/readme-screenshots.json"; then
  echo "a manifest change did not select the README gate" >&2
  exit 1
fi
if ci_local_readme_needed "internal/folderdigest/scan.go" "scripts/smoke.sh"; then
  echo "a backend-only change selected the README gate" >&2
  exit 1
fi
if ci_local_readme_needed; then
  echo "no changes selected the README gate" >&2
  exit 1
fi

# Release scope is independent of both Go unit selection and README capture.
# Keep additions to the workflow directory in scope, not only named workflows.
for input in .github/workflows/{ci.yml,new.yaml} build/{macos/create-dmg.sh,windows/ori-agent.wxs} \
    .goreleaser.yaml VERSION Makefile go.mod go.sum assets/AppIcon.icns cmd/supervised-reader/main.swift \
    internal/{version/version,updatehttp/handlers,updatemanager/manager,mackeychain/key,maccontacts/helper,maccalendar/helper,menubar/controller}.go \
    scripts/{release.sh,create-release.sh,release-candidate.py,rc_test_report.py} \
    scripts/{smoke-installed.test.py,smoke-macos-dmg.sh,build-folder-picker.sh,test-all-installers.sh} \
    docs/{RELEASE_CHECKLIST,RC_TEST_PROTOCOL,MACOS_SIGNING,TESTING_INSTALLERS}.md new-tool/unknown; do
  ci_local_release_needed docs/guide.md "$input" || { echo "missed release input: $input" >&2; exit 1; }
done
ci_local_release_needed || { echo 'empty scope skipped test-release' >&2; exit 1; }
if ci_local_release_needed internal/workspace/store.go internal/web/static/ui.js docs/guide.md \
    tests/map.spec.ts README.md scripts/devtools-project.test.py; then
  echo 'unrelated product and docs changes selected test-release' >&2
  exit 1
fi

# This checkout's diff can select test-release. The disposable adapter tests
# below the shell suite check the exact decision for controlled diffs.
# A dry run prints the plan in CI's order and executes nothing.
unset ORI_CI_LOCAL_PR_UNITS BASE_BRANCH
full="$(cd "$repo_root" && bash scripts/ci-local.sh --dry-run --no-fetch --readme)"
grep -Eq 'ci-local: gates: gofmt vet wails-modes (test-release )?lint-new build unit-tests devtools test-js lint-js format-js character-assets gosec-new readme$' <<<"$full" || {
  echo "unexpected full plan:" >&2
  printf '%s\n' "$full" >&2
  exit 1
}
grep -q 'ci-local: dry run, nothing executed' <<<"$full"

quick="$(cd "$repo_root" && bash scripts/ci-local.sh --dry-run --no-fetch --quick)"
grep -Eq 'ci-local: gates: gofmt vet wails-modes (test-release )?lint-new test-unit devtools test-js lint-js format-js character-assets$' <<<"$quick" || {
  echo "unexpected quick plan:" >&2
  printf '%s\n' "$quick" >&2
  exit 1
}
grep -q 'readme gate skipped (--quick)' <<<"$quick"

skipped="$(cd "$repo_root" && bash scripts/ci-local.sh --dry-run --no-fetch --no-readme)"
grep -q 'readme gate skipped (--no-readme)' <<<"$skipped"
grep -Eq 'ci-local: gates: gofmt vet wails-modes (test-release )?lint-new build unit-tests devtools test-js lint-js format-js character-assets gosec-new$' <<<"$skipped"

if (cd "$repo_root" && bash scripts/ci-local.sh --dry-run --bogus >/dev/null 2>&1); then
  echo "an unknown flag was accepted" >&2
  exit 1
fi

# PR mode only replaces the unit entry, and never when the dev base is unknown.
pr_plan() { (cd "$repo_root" && ORI_CI_LOCAL_PR_UNITS=1 bash scripts/ci-local.sh --dry-run --readme "$@"); }
grep -Eq "ci-local: gates: gofmt vet wails-modes (test-release )?lint-new build pr-unit-tests devtools test-js lint-js format-js character-assets gosec-new readme$" <<<"$(pr_plan)"
for opts in '--no-fetch' '--base=origin/main'; do
  grep -q 'lint-new build unit-tests devtools' <<<"$(pr_plan "$opts")"
done
grep -q 'lint-new build unit-tests devtools' <<<"$(BASE_BRANCH=main pr_plan)"
grep -q 'lint-new test-unit devtools' <<<"$(pr_plan --quick)"

# The full gate delegates to CI's canonical coverage-enabled runner, rather
# than duplicating flags that can drift. Inherited hosted scope must not shard it.
unit_sandbox="$(mktemp -d "${TMPDIR:-/tmp}/ori-ci-unit-contract.XXXXXX")"
holder=""
trap '[[ -z "$holder" ]] || kill "$holder" 2>/dev/null || true; rm -rf "$unit_sandbox"' EXIT
mkdir "$unit_sandbox/scripts" "$unit_sandbox/locks"
export XDG_CACHE_HOME="$unit_sandbox/cache" TMPDIR="$unit_sandbox"
cat > "$unit_sandbox/scripts/run-unit-tests.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ $# == 0 && -z "${RUNNER_OS:-}${ORI_UNIT_SHARD:-}${ORI_UNIT_SHARD_COUNT:-}" ]]
printf 'canonical full unit runner invoked\n'
printf 'parallel=%s\n' "${ORI_UNIT_TEST_PARALLEL:-}"
printf 'cache=%s\n' "${ORI_UNIT_TEST_CACHE:-}"
printf 'race_skip=%s\n' "${ORI_UNIT_RACE_SKIP-unset}"
printf 'trimpath=%s\n' "${ORI_UNIT_TRIMPATH-unset}"
printf 'lock=%s\n' "$(readlink "$ORI_CI_LOCAL_LOCK_DIR/ori-ci-local-unit-tests.lock" || true)"
touch "$UNIT_RAN"
exit "${UNIT_STATUS:-0}"
STUB
chmod 700 "$unit_sandbox/scripts/run-unit-tests.sh"
# The tests own their lock directory, so a real gate running on this machine
# neither blocks them nor sees their locks, and a caller's queue or package
# settings do not leak in.
unset ORI_CI_LOCAL_LOCK ORI_UNIT_TEST_PARALLEL ORI_UNIT_TEST_CACHE ORI_CI_LOCAL_ADAPTIVE ORI_CI_LOCAL_BUDGET
unset ORI_UNIT_RACE_SQLITE ORI_UNIT_RACE_SKIP ORI_CI_LOCAL_RERUN_WINDOW ORI_UNIT_TRIMPATH
export ORI_CI_LOCAL_LOCK_DIR="$unit_sandbox/locks" ORI_CI_LOCAL_LOCK_POLL=0.1 UNIT_RAN="$unit_sandbox/ran"
lock="$ORI_CI_LOCAL_LOCK_DIR/ori-ci-local-unit-tests.lock"
run_unit_gate() {
  rm -f "$UNIT_RAN"
  (cd "$unit_sandbox" && ci_local_run_gate unit-tests origin/dev)
}
fail() {
  echo "$1" >&2
  [[ -z "${2:-}" ]] || printf '%s\n' "$2" >&2
  exit 1
}

# Concurrent worktrees must wait for the linter's own lock and still lint
# against the base fetched at the start of their gate.
lint_plan="$(make -C "$repo_root" -n lint-new LINT_BASE=selected-base)"
grep -q '^golangci-lint run .*--allow-serial-runners .*--new-from-merge-base="selected-base"' <<<"$lint_plan" ||
  fail 'lint-new must serialize with other worktrees and use the selected base' "$lint_plan"

# Exercise the real planner wiring offline. Other worktrees may advance
# origin/dev during a lint run, so the unit gate gets the fetched SHA, not a ref.
pr_repo="$unit_sandbox/pr"
git init -qb dev "$pr_repo"
git -C "$pr_repo" -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m base
git -C "$pr_repo" remote add origin .
pr_main() (
  cd "$pr_repo"
  ci_local_run_gate() { echo "run:$1:$2"; }
  ORI_CI_LOCAL_PR_UNITS=1 ci_local_main --no-readme
)
pr_result="$(pr_main)"
grep -qx "run:pr-unit-tests:$(git -C "$pr_repo" rev-parse HEAD)" <<<"$pr_result" || fail 'unit planner did not get the fetched commit' "$pr_result"
git -C "$pr_repo" remote remove origin
git -C "$pr_repo" update-ref refs/remotes/origin/dev HEAD
# An ordinary docs-only diff would skip the release suite with a fresh base.
touch "$pr_repo/README.md"
git -C "$pr_repo" add README.md
git -C "$pr_repo" -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm docs
pr_result="$(pr_main 2>&1)"
grep -qx 'run:unit-tests:origin/dev' <<<"$pr_result" || fail 'an unsuccessful fetch did not restore full units' "$pr_result"
grep -qx 'run:test-release:origin/dev' <<<"$pr_result" || fail 'failed fetch skipped test-release' "$pr_result"
if (cd "$pr_repo" && ORI_CI_LOCAL_DELIVERY=1 ci_local_main --dry-run >/dev/null 2>&1); then
  fail 'delivery accepted a dry run'
fi
if (cd "$pr_repo" && ci_local_main --base=missing --no-fetch --dry-run >/dev/null 2>&1); then
  fail 'a missing diff was treated as an empty selection'
fi
# The gate runs under "if !", so errexit cannot propagate a failed sub-step.
for failing in ci readme:test readme-check; do
  (
    cd "$pr_repo"
    npm() { [[ "$*" != *"$failing"* ]]; }
    make() { [[ "$*" != "$failing" ]]; }
    npx() { return 0; }
    bash() { return 0; }
    if ci_local_run_gate readme origin/dev; then fail "ignored failed $failing"; fi
  )
done

# The build gate runs CI's target into a directory of its own, so the
# checkout's bin/ is untouched, and removes it whether or not the build passed.
(
  cd "$pr_repo"
  make() {
    [[ $# == 2 && "$1" == build && "$2" == BUILD_DIR=* ]] || return 9
    printf '%s\n' "${2#BUILD_DIR=}" > "$unit_sandbox/build-dir"
    touch "${2#BUILD_DIR=}/ori-agent"
    return "${BUILD_STATUS:-0}"
  }
  ci_local_run_gate build origin/dev || fail 'the build gate failed a successful build'
  built="$(cat "$unit_sandbox/build-dir")"
  [[ "$built" != "$pr_repo"/* && ! -e "$built" ]] || fail 'the build gate built into the checkout or left its directory' "$built"
  status=0
  BUILD_STATUS=4 ci_local_run_gate build origin/dev || status=$?
  [[ "$status" == 4 ]] || fail "a failed build returned $status, not 4"
  [[ ! -e "$(cat "$unit_sandbox/build-dir")" ]] || fail 'a failed build left its directory'
)

unit_result="$(
  export RUNNER_OS=macOS ORI_UNIT_SHARD=2 ORI_UNIT_SHARD_COUNT=4
  run_unit_gate
)"
grep -qx 'canonical full unit runner invoked' <<<"$unit_result" ||
  fail "full unit gate did not invoke the unsharded canonical runner" "$unit_result"

# Half the CPUs by default, the caller's number when given.
grep -qx "parallel=$(ci_local_unit_parallel)" <<<"$unit_result" || fail "unit gate did not pass the default parallelism" "$unit_result"
[[ "$(ci_local_unit_parallel)" -ge 2 ]] || fail "default parallelism below two"
(
  getconf() { echo 10; }
  [[ "$(ci_local_unit_parallel)" == 5 ]]
  getconf() { echo 1; }
  [[ "$(ci_local_unit_parallel)" == 2 ]]
  getconf() { return 1; }
  [[ "$(ci_local_unit_parallel)" == 2 ]]
  [[ "$(ORI_UNIT_TEST_PARALLEL=1 ci_local_unit_parallel)" == 1 ]]
  for invalid in 0 -2 1.5 many; do
    if ORI_UNIT_TEST_PARALLEL="$invalid" ci_local_unit_parallel 2>/dev/null; then
      fail "accepted invalid package parallelism $invalid"
    fi
  done
)
grep -q 'serialized (adaptive off) · 0 workers free' <<<"$unit_result" || fail 'missing serial allocation' "$unit_result"
unit_result="$(ORI_UNIT_TEST_PARALLEL=7 run_unit_gate)"
grep -q 'allocated 7 package workers .*0 workers free' <<<"$unit_result" || fail 'missing exclusive allocation' "$unit_result"
grep -qx 'parallel=7' <<<"$unit_result" || fail "ORI_UNIT_TEST_PARALLEL was not passed through" "$unit_result"

# Go's test cache serves unchanged packages by default; the caller can insist on
# CI's fresh run of every package.
grep -qx 'cache=1' <<<"$unit_result" || fail "unit gate did not let unchanged packages come from the test cache" "$unit_result"
unit_result="$(ORI_UNIT_TEST_CACHE=0 run_unit_gate)"
grep -qx 'cache=0' <<<"$unit_result" || fail "ORI_UNIT_TEST_CACHE=0 was not passed through" "$unit_result"

# The local race run leaves SQLite's translated C library, its C runtime and
# its allocator uninstrumented, and says so. The caller can ask for CI's flags,
# and anything but 0 or 1 runs nothing.
grep -qx 'race_skip=modernc.org/sqlite/lib modernc.org/libc/... modernc.org/memory' <<<"$unit_result" ||
  fail "the unit gate did not name SQLite's own packages" "$unit_result"
grep -q "SQLite's own code runs without race instrumentation" <<<"$unit_result" || fail 'the unit gate did not say what it left uninstrumented' "$unit_result"
unit_result="$(ORI_UNIT_RACE_SQLITE=1 run_unit_gate)"
grep -qx 'race_skip=' <<<"$unit_result" || fail "ORI_UNIT_RACE_SQLITE=1 still left SQLite uninstrumented" "$unit_result"
if invalid_result="$(ORI_UNIT_RACE_SQLITE=yes run_unit_gate 2>&1)" || [[ -e "$UNIT_RAN" ]]; then
  fail 'an invalid ORI_UNIT_RACE_SQLITE ran the unit gate' "$invalid_result"
fi
[[ " $(ci_local_race_skip) " != *' modernc.org/sqlite '* ]] || fail 'the Go driver between Ori and SQLite must stay instrumented'

# The local run compiles with -trimpath so worktrees share Go's build cache,
# and says so. The caller can keep full source paths, as CI does, and anything
# but 0 or 1 runs nothing.
unit_result="$(run_unit_gate)"
grep -qx 'trimpath=1' <<<"$unit_result" || fail 'the unit gate did not ask for -trimpath' "$unit_result"
grep -q 'packages compile with -trimpath' <<<"$unit_result" || fail 'the unit gate did not say it trims paths' "$unit_result"
unit_result="$(ORI_UNIT_TRIMPATH=0 run_unit_gate)"
grep -qx 'trimpath=0' <<<"$unit_result" || fail 'ORI_UNIT_TRIMPATH=0 was not passed through' "$unit_result"
grep -q 'packages keep their full source paths' <<<"$unit_result" || fail 'the unit gate did not say it keeps full paths' "$unit_result"
if invalid_result="$(ORI_UNIT_TRIMPATH=yes run_unit_gate 2>&1)" || [[ -e "$UNIT_RAN" ]]; then
  fail 'an invalid ORI_UNIT_TRIMPATH ran the unit gate' "$invalid_result"
fi

# The runner holds the lock, recorded by the queue supervisor, and leaves none behind.
grep -Eq "^lock=[0-9]+[|]" <<<"$unit_result" || fail "the runner did not hold the unit-test lock" "$unit_result"
[[ ! -L "$lock" ]] || fail "the unit-test lock outlived the gate"

# A failing run releases the lock and keeps its status.
status=0
UNIT_STATUS=3 run_unit_gate >/dev/null || status=$?
[[ "$status" -eq 3 ]] || fail "a failing unit gate returned $status, not 3"
[[ ! -L "$lock" ]] || fail "a failing unit gate left its lock"

# Another worktree's live gate holds the lock: this one queues, names it, and
# runs once it is released.
sleep 30 &
holder=$!
ln -sn "$holder|$(ps -o lstart= -p "$holder")|$(date +%s)|09:00|feature/other|/x/worktrees/other" "$lock"
run_unit_gate > "$unit_sandbox/queued.log" 2>&1 &
queued=$!
for ((i = 0; i < 100; i++)); do
  grep -q 'queued behind' "$unit_sandbox/queued.log" && break
  sleep 0.05
done
grep -q 'ci-local: unit tests queued behind other (feature/other), running since 09:00' "$unit_sandbox/queued.log" ||
  fail "a queued gate did not name the holder" "$(cat "$unit_sandbox/queued.log")"
sleep 0.3
[[ ! -e "$UNIT_RAN" ]] || fail "a queued gate ran while another held the lock"
rm -f "$lock"
wait "$queued" || fail "the queued gate failed after the lock was released" "$(cat "$unit_sandbox/queued.log")"
[[ -e "$UNIT_RAN" ]] || fail "the queued gate never ran"
grep -q 'waited .* for the unit-test lock' "$unit_sandbox/queued.log" || fail "the queued gate did not say how long it waited"

# With the queue turned off, a held lock is neither waited for nor touched.
ln -sn "$holder|$(ps -o lstart= -p "$holder")|$(date +%s)|09:00|feature/other|/x/worktrees/other" "$lock"
held="$(readlink "$lock")"
ORI_CI_LOCAL_LOCK=0 run_unit_gate >/dev/null || fail "the unit gate failed with the queue turned off"
[[ -e "$UNIT_RAN" && "$(readlink "$lock")" == "$held" ]] || fail "ORI_CI_LOCAL_LOCK=0 still used the lock"
rm -f "$lock"

# A lock whose gate is gone, or whose pid now belongs to another process, is
# cleared rather than waited on forever.
kill "$holder"
wait "$holder" 2>/dev/null || true
ln -sn "$holder|$(date)|0|09:00|feature/gone|/x/worktrees/gone" "$lock"
holder=""
unit_result="$(run_unit_gate)"
grep -q 'cleared a unit-test lock left by gone (feature/gone)' <<<"$unit_result" || fail "a dead gate's lock was not cleared" "$unit_result"
ln -sn "$$|Mon Jan  1 00:00:00 2001|0|09:00|feature/reused|/x/worktrees/reused" "$lock"
unit_result="$(run_unit_gate)"
grep -q 'cleared a unit-test lock left by reused (feature/reused)' <<<"$unit_result" || fail "a reused pid kept its lock" "$unit_result"
[[ ! -L "$lock" ]] || fail "the unit-test lock outlived the gate"

# Never start another suite without a functioning queue.
if ORI_CI_LOCAL_LOCK_DIR="$unit_sandbox/missing" run_unit_gate > /dev/null 2>&1; then
  fail "a missing queue directory was ignored"
fi
[[ ! -e "$UNIT_RAN" ]] || fail "the unit gate ran without a lock directory"

# The gofmt gate formats with the Go that go.mod pins, not the gofmt on PATH.
# A newer local gofmt aligns some literals differently and passes what CI's
# rejects. The helper's gofmt must belong to the toolchain go.mod names.
gofmt_bin="$("$repo_root/scripts/go-toolchain-gofmt.sh" 2>/dev/null)"
[[ -x "$gofmt_bin" ]] || fail "go-toolchain-gofmt.sh did not print an executable gofmt" "$gofmt_bin"
pinned_version="$(awk '$1 == "toolchain" { sub(/^go/, "", $2); print $2; exit }' "$repo_root/go.mod")"
[[ -n "$pinned_version" ]] || pinned_version="$(awk '$1 == "go" { print $2; exit }' "$repo_root/go.mod")"
gofmt_goroot="$(dirname "$(dirname "$gofmt_bin")")"
if [[ "$gofmt_bin" != "$(command -v gofmt)" ]]; then
  # A toolchain download dir is named ...-go<version>.<os>-<arch>; a local
  # install reports its version in VERSION. Either must name the pin.
  [[ "$gofmt_goroot" == *"go${pinned_version}."* || "$(head -n1 "$gofmt_goroot/VERSION" 2>/dev/null)" == "go${pinned_version}" ]] ||
    fail "the gofmt helper did not pick go ${pinned_version}" "$gofmt_bin"
fi
grep -q 'go-toolchain-gofmt.sh' "$repo_root/scripts/ci-local.sh" || fail "the ci-local gofmt gate does not use the pinned toolchain's gofmt"
grep -q 'go-toolchain-gofmt.sh' "$repo_root/scripts/pre-release-check.sh" || fail "pre-release-check does not use the pinned toolchain's gofmt"

printf 'ci-local pins gosec to CI, selects the release and README gates, plans in CI order, uses the full canonical unit runner, respects the shared unit queue, and formats with the Go that go.mod pins\n'
