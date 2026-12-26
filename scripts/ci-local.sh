#!/usr/bin/env bash
#
# ci-local.sh — run CI's gates locally, in CI's order, with CI's pins, before a
# PR is opened. `wt pr` runs it first and pushes nothing when a gate fails;
# `make ci-local` runs it on demand.
#
#   ./scripts/ci-local.sh [--quick] [--readme|--no-readme] [--base REF]
#                         [--keep-going] [--no-fetch] [--dry-run]
#
# Gates, in the order CI's jobs would report them:
#   fetch       git fetch origin dev, so the ratchets below compare against the
#               real base (a stale origin/dev lies about "new" findings)
#   gofmt       gofmt -l on the Go files this branch changed
#   vet         go vet on the packages this branch changed
#   wails-modes make check-wails-modes, as CI's Lint
#   test-release  offline workflow, release and installer contracts for release
#               inputs or uncertain changes (make test-release)
#   lint-new    make lint-new: golangci-lint ratcheted against the base, as CI's Lint
#   build       make build into a throwaway directory, as CI's macOS job. On a
#               Mac wt pr reports a pass of the whole gate to GitHub, and the
#               pull request then runs no hosted test (skipped by --quick)
#   pr-unit-tests  wt pr requests CI's dev-PR scope (ORI_CI_LOCAL_PR_UNITS=1):
#               skip units for reviewed docs/frontend/devtools paths, race-test affected
#               packages, or fall back to unit-tests. Set 0 to force full units.
#   unit-tests  CI's canonical scripts/run-unit-tests.sh, with the full package
#               scope, race detector and atomic coverage (not make test, which
#               also runs suites CI does not gate on). --quick uses affected
#               or full short units on branch and working changes. Worktrees
#               sharing $TMPDIR serialize by default, using half the CPUs for
#               package workers. ORI_CI_LOCAL_ADAPTIVE=1 opts into bounded
#               overlap on sustained Mac headroom; ORI_UNIT_TEST_PARALLEL=N
#               fixes the per-run worker count. The heaviest packages
#               start first, and packages whose inputs did not change come
#               back from Go's test cache (ORI_UNIT_TEST_CACHE=0 reruns every
#               package, as CI does; use it when chasing a flake). SQLite's
#               own code runs without race instrumentation here and with it in
#               CI (ORI_UNIT_RACE_SQLITE=1 instruments it here too). A unit run
#               that fails earns its checkout one rerun at the front of the
#               line within the hour (ORI_CI_LOCAL_RERUN_WINDOW=seconds, 0 off).
#               Packages compile with -trimpath, so worktrees holding the same
#               code share Go's build cache (ORI_UNIT_TRIMPATH=0 keeps full
#               source paths in stack traces, as CI does)
#   devtools    make test-devtools (fake-tool wrappers and Ori-owned adapters)
#   test-js     make test-js (npm run test:modules), as CI's Frontend Lint
#   lint-js     npm run lint, as CI's Frontend Lint
#   format-js   npm run format:check, as CI's Frontend Lint
#   character-assets  npm run test:character-assets, as CI's Frontend Lint
#   gosec-new   scripts/smoke.sh gosec-new with gosec pinned to CI's version,
#               installed on first use into a cached tool dir (skipped by --quick)
#   readme      Local README gate: npm run readme:test, make readme-check, a
#               disposable capture, and the tracked-README-files check. Runs when
#               the branch touches a path the README scenes photograph (--readme
#               forces it, --no-readme skips it, --quick skips it)
#
# A gate that cannot run (a missing tool) fails loudly with the install command
# rather than being skipped: a skipped gate is how a red CI happens.
#
# Every gate reports pass/fail and its duration; the first failure stops the run
# unless --keep-going is given. --dry-run prints the plan and runs nothing.
set -euo pipefail

# The version CI pins in .github/workflows/ci.yml (the securego/gosec action's
# "pinned action/image" comment). scripts/ci-local.test.sh keeps them equal.
GOSEC_VERSION="2.29.0"

CI_LOCAL_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Paths whose change means the README scenes may photograph something new.
CI_LOCAL_README_PATHS=(
  'internal/web/'
  'internal/server/routes.go'
  'README.md'
  'docs/images/'
  'docs/readme-screenshots.json'
  'tests/readme-capture.spec.ts'
  'scripts/readme'
  'scripts/readme-refresh.sh'
)

ci_local_usage() {
  sed -n '2,/^set -/ { /^#/p; }' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# ci_local_readme_needed reports (exit 0) whether any of the given changed
# paths falls under a README-photographed path.
ci_local_readme_needed() {
  local path prefix
  for path in "$@"; do
    for prefix in "${CI_LOCAL_README_PATHS[@]}"; do
      if [[ "$path" == "$prefix"* ]]; then
        return 0
      fi
    done
  done
  return 1
}

# Only skip the release suite for known unrelated changes. In particular all
# workflows (the signing contract scans them), build/, packaged commands, root
# manifests and new tooling default to testing. The diff includes deleted paths
# and both ends of renames; never require an input to still exist on disk.
ci_local_release_needed() {
  local path
  (( $# )) || return 0
  for path in "$@"; do
    case "$path" in
      docs/*RELEASE*|docs/RC_*|docs/*INSTALL*|docs/MACOS_SIGNING.md|\
      internal/version/*|internal/updatehttp/*|internal/updatemanager/*|\
      internal/menubar/*|internal/maccalendar/*|internal/maccontacts/*|internal/mackeychain/*) return 0 ;;
      internal/*|tests/*|test/*|examples/*|extensions/*|workspace_templates/*|\
      .agents/*|.claude/*|docs/*.md|docs/images/*|README.md|AGENTS.md|CLAUDE.md|\
      eslint.config.js|.prettier*|playwright*.config.ts|scripts/readme/*|\
      scripts/demo-*|scripts/devtools-project.test.py|scripts/lib/feature-claude-profile.py) ;;
      *) return 0 ;;
    esac
  done
  return 1
}

# wt pr uses the recorded base for epic children, even when BASE_BRANCH
# defaults to dev. A dev diff can hide a deletion relative to that epic.
# Keep existing ratchets and run the release suite on non-dev/unknown targets.
ci_local_targets_dev() {
  local branch recorded
  [[ "${BASE_BRANCH:-dev}" == dev ]] || return 1
  branch="$(git symbolic-ref -q HEAD)" || return 1
  if recorded="$(git config --get "branch.${branch#refs/heads/}.ori-devflow-base")"; then
    [[ "$recorded" == dev ]]
  else
    [[ $? == 1 ]] # no recorded override
  fi
}

# ci_local_tools_dir is where pinned tools are cached between runs.
ci_local_tools_dir() {
  if [[ -n "${ORI_TOOLS_DIR:-}" ]]; then
    printf '%s\n' "$ORI_TOOLS_DIR"
  elif [[ -n "${XDG_CACHE_HOME:-}" ]]; then
    printf '%s/ori-tools\n' "$XDG_CACHE_HOME"
  elif [[ -n "${HOME:-}" && -w "$HOME" ]]; then
    printf '%s/.cache/ori-tools\n' "$HOME"
  else
    printf '%s/ori-tools\n' "${TMPDIR:-/tmp}"
  fi
}

# ci_local_gosec_bin prints the path of gosec at CI's version, installing it
# on first use. Prints nothing (and fails) when it cannot be installed.
ci_local_gosec_bin() {
  local dir bin
  dir="$(ci_local_tools_dir)/gosec-${GOSEC_VERSION}"
  bin="$dir/gosec"
  if [[ ! -x "$bin" ]]; then
    echo "Installing gosec ${GOSEC_VERSION} (CI's pin) into $dir …" >&2
    mkdir -p "$dir"
    if ! GOBIN="$dir" GOFLAGS=-mod=mod python3 -B "$CI_LOCAL_SCRIPT_DIR/local_cache.py" run go install "github.com/securego/gosec/v2/cmd/gosec@v${GOSEC_VERSION}" >&2; then
      echo "Could not install gosec ${GOSEC_VERSION}. Install it by hand: GOBIN=$dir go install github.com/securego/gosec/v2/cmd/gosec@v${GOSEC_VERSION}" >&2
      return 1
    fi
  fi
  printf '%s\n' "$bin"
}

# Let the queue own its ticket, lock and child process group. A foreground
# command would defer Bash's traps until the entire wait or suite finished.
ci_local_with_unit_lock() {
  # Inside the queued command, after admission (also for the unqueued mode).
  # Waiting worktrees must not hold cache leases and prevent idle maintenance.
  set -- python3 -B "$CI_LOCAL_SCRIPT_DIR/local_cache.py" units "$@"
  if [[ "${ORI_CI_LOCAL_LOCK:-1}" == 0 ]]; then
    if [[ -n "${queue_workers:-}" ]]; then ORI_UNIT_TEST_PARALLEL="$queue_workers" "$@"; else "$@"; fi
    return
  fi
  local queue_pid status=0
  if [[ -n "${queue_workers:-}" ]]; then set -- --workers "$queue_workers" "$@"; fi
  python3 -Bu "$CI_LOCAL_SCRIPT_DIR/ci-unit-queue.py" "${queue_kind:-full}" "${unit_snapshot:-}" "$@" &
  queue_pid=$!
  trap 'kill -TERM "$queue_pid" 2>/dev/null || :; wait "$queue_pid" || :; exit 130' INT
  trap 'kill -TERM "$queue_pid" 2>/dev/null || :; wait "$queue_pid" || :; exit 143' TERM HUP
  wait "$queue_pid" || status=$?
  trap - INT TERM HUP
  return "$status"
}

# ci_local_unit_parallel prints how many packages the local unit gate tests at
# once: half the CPUs, at least two. Go's default runs one -race binary per CPU,
# each with a thread per CPU, which on its own oversubscribes a laptop.
ci_local_unit_parallel() {
  local cpus override="${ORI_UNIT_TEST_PARALLEL:-}"
  if [[ -n "$override" ]]; then
    if [[ ! "$override" =~ ^[1-9][0-9]*$ ]]; then
      echo 'ci-local: ORI_UNIT_TEST_PARALLEL must be a positive integer' >&2
      return 2
    fi
    printf '%s\n' "$override"
    return
  fi
  cpus="$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
  [[ "$cpus" =~ ^[1-9][0-9]*$ ]] || cpus=4
  if (( cpus / 2 > 2 )); then
    printf '%s\n' "$(( cpus / 2 ))"
  else
    printf '2\n'
  fi
}

# ci_local_race_skip prints the packages the local race run compiles without
# race instrumentation: SQLite itself. modernc.org/sqlite/lib is the C library
# translated to Go, with its C runtime and allocator beside it, so -race follows
# every memory access SQLite makes. Under it a fresh database took 5.2 s here
# against 0.6 s without, and one full suite opened about 1,200 of them. A cgo
# build of SQLite is never instrumented either. Ori's packages, the standard
# library and the Go driver between them (modernc.org/sqlite) stay
# instrumented, so a race in how Ori shares a database is still reported.
# CI instruments everything; ORI_UNIT_RACE_SQLITE=1 does the same here.
ci_local_race_skip() {
  case "${ORI_UNIT_RACE_SQLITE:-0}" in
    0) printf '%s\n' 'modernc.org/sqlite/lib modernc.org/libc/... modernc.org/memory' ;;
    1) ;;
    *)
      echo 'ci-local: ORI_UNIT_RACE_SQLITE must be 0 or 1' >&2
      return 2
      ;;
  esac
}

# ci_local_trimpath prints 1 when the local unit run compiles with -trimpath.
# Go's build cache keys each of Ori's packages on the directory it was compiled
# in, so every worktree compiled the whole tree again: 304 s for a second
# checkout of one commit here, against 105 s with the flag, and 2.1 GB less
# added to the cache. The price is module-relative file paths in stack traces
# and runtime.Caller, so a test must find the repository from its working
# directory, never from its own source path. ORI_UNIT_TRIMPATH=0 turns it off.
ci_local_trimpath() {
  case "${ORI_UNIT_TRIMPATH:-1}" in
    0 | 1) printf '%s\n' "${ORI_UNIT_TRIMPATH:-1}" ;;
    *)
      echo 'ci-local: ORI_UNIT_TRIMPATH must be 0 or 1' >&2
      return 2
      ;;
  esac
}

ci_local_main() {
  local quick=0 readme="auto" base="origin/dev" keep_going=0 fetch=1 dry_run=0 arg
  local begin=$SECONDS unit_snapshot=""
  local delivery="${ORI_CI_LOCAL_DELIVERY:-0}"
  unset ORI_CI_LOCAL_DELIVERY
  for arg in "$@"; do
    if [[ "$delivery" == 1 && "$arg" != --readme && "$arg" != --keep-going ]]; then
      echo "ci-local: refusing $arg at delivery" >&2
      return 2
    fi
    case "$arg" in
      --quick) quick=1 ;;
      --readme) readme="yes" ;;
      --no-readme) readme="no" ;;
      --base=*) base="${arg#--base=}" ;;
      --keep-going) keep_going=1 ;;
      --no-fetch) fetch=0 ;;
      --dry-run) dry_run=1 ;;
      -h | --help)
        ci_local_usage
        return 0
        ;;
      *)
        echo "ci-local: unknown argument $arg" >&2
        ci_local_usage >&2
        return 2
        ;;
    esac
  done
  if [[ "$base" == "--base" ]]; then
    echo "ci-local: use --base=REF" >&2
    return 2
  fi

  local repo_root
  repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
    echo "ci-local: not in a git checkout" >&2
    return 2
  }
  cd "$repo_root"

  if (( ! dry_run )); then
    python3 -B "$CI_LOCAL_SCRIPT_DIR/local_cache.py" gate || return 1
    unit_snapshot="$(python3 "$CI_LOCAL_SCRIPT_DIR/ci-unit-queue.py" snapshot)" || return 1
  fi

  local unit_gate=unit-tests release_reason=""
  case "${ORI_CI_LOCAL_PR_UNITS:-0}" in
    0) ;;
    1)
      if [[ "$base" == origin/dev && "${BASE_BRANCH:-dev}" == dev && "$fetch" == 1 ]]; then
        unit_gate=pr-unit-tests
      else
        echo 'ci-local: unit scope full — PR scoping requires a fetch and a dev target'
      fi ;;
    *) echo 'ci-local: ORI_CI_LOCAL_PR_UNITS must be 0 or 1' >&2; return 2 ;;
  esac
  if (( fetch )) && (( ! dry_run )); then
    if ! git fetch -q origin "${base#origin/}" 2>/dev/null; then
      echo "ci-local: could not fetch ${base}; using full unit scope and ratcheting against the local ref" >&2
      unit_gate=unit-tests
      release_reason="base fetch failed"
      [[ "$delivery" != 1 ]] || return 1
    else
      # Pin every ratchet and the scope planner to this fetch. A fetch in
      # another worktree may move the tracking ref while we wait for tests.
      base="$(git rev-parse --verify 'FETCH_HEAD^{commit}')" || return 1
    fi
  fi

  local -a changed go_files go_packages
  local diff_file line dir
  diff_file="$(mktemp)" || return 1
  local quick_scope="" selection="" diff_status=0
  local -a quick_packages
  quick_packages=()
  if (( quick )); then
    python3 "$CI_LOCAL_SCRIPT_DIR/ci-feedback.py" changes "$base" > "$diff_file" || diff_status=$?
  else
    git diff --no-renames --name-only -z "$base"...HEAD -- > "$diff_file" || diff_status=$?
  fi
  if (( diff_status )); then
    rm -f "$diff_file"
    echo "ci-local: cannot determine changes against $base" >&2
    return 1
  fi
  changed=()
  while IFS= read -r -d '' line; do
    [[ -n "$line" ]] && changed+=("$line")
  done < "$diff_file"
  if (( quick )); then
    echo 'ci-local: quick feedback only · branch + staged + unstaged + untracked paths'
    if (( ! ${#changed[@]} && dry_run )); then
      echo 'ci-local: empty selection (dry run)'
    elif ! selection="$(python3 "$CI_LOCAL_SCRIPT_DIR/ci-feedback.py" quick < "$diff_file")"; then
      rm -f "$diff_file"
      return 1
    else
      quick_scope="${selection%%$'\n'*}"
      case "$quick_scope" in
        affected|full)
          while IFS= read -r line; do
            [[ -n "$line" ]] && quick_packages+=("$line")
          done <<< "${selection#*$'\n'}"
          if [[ "$quick_scope" == affected ]]; then
            echo "ci-local: affected short units including importers (${#quick_packages[@]})"
            printf '  %s\n' "${quick_packages[@]}"
          else
            echo "ci-local: full short units (${#quick_packages[@]}) — broad or uncertain change"
          fi ;;
        docs|frontend|devtools) echo "ci-local: no Go units selected by $quick_scope policy" ;;
        *) rm -f "$diff_file"; echo 'ci-local: invalid quick plan' >&2; return 1 ;;
      esac
    fi
  fi
  rm -f "$diff_file"
  go_files=()
  go_packages=()
  for line in "${changed[@]:-}"; do
    [[ "$line" == *.go && -f "$line" ]] || continue
    go_files+=("./$line")
    dir="$(dirname "./$line")"
    local seen=0 existing
    for existing in "${go_packages[@]:-}"; do
      if [[ "$existing" == "$dir" ]]; then seen=1; break; fi
    done
    if (( ! seen )); then go_packages+=("$dir"); fi
  done

  local readme_reason="" run_readme=0
  case "$readme" in
    yes) run_readme=1; readme_reason="--readme" ;;
    no) readme_reason="--no-readme" ;;
    auto)
      if (( quick )); then
        readme_reason="--quick"
      elif ci_local_readme_needed "${changed[@]:-}"; then
        run_readme=1
        readme_reason="the branch touches a README-photographed path"
      else
        readme_reason="no README-photographed path changed vs $base"
      fi
      ;;
  esac
  if (( quick )) && [[ "$readme" == "yes" ]]; then
    run_readme=1
  fi

  # Git's three-dot diff can choose just one of several merge bases.
  # A missing diff already stopped the gate above; ambiguity cannot narrow it.
  local merge_bases
  if [[ -z "$release_reason" ]]; then
    if ci_local_release_needed "${changed[@]:-}"; then
      release_reason="release inputs or unclassified changes"
    elif ! ci_local_targets_dev; then
      release_reason="non-dev or unknown PR target"
    elif ! merge_bases="$(git merge-base --all "$base" HEAD)" || [[ -z "$merge_bases" || "$merge_bases" == *$'\n'* ]]; then
      release_reason="uncertain merge base"
    fi
  fi

  # The plan: one line per gate, in order.
  local -a plan
  plan=("gofmt" "vet" "wails-modes")
  if [[ -n "$release_reason" ]]; then plan+=("test-release"); fi
  plan+=("lint-new")
  if (( quick )); then plan+=("test-unit"); else plan+=("build" "$unit_gate"); fi
  plan+=("devtools" "test-js" "lint-js" "format-js" "character-assets")
  if (( ! quick )); then plan+=("gosec-new"); fi
  if (( run_readme )); then plan+=("readme"); fi

  echo "ci-local: base $base · ${#changed[@]} changed file(s) · mode $([[ $quick == 1 ]] && echo quick || echo full)"
  # The gates read the branch as committed, which is what a PR carries.
  local dirty
  dirty="$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
  if (( ! quick )) && [[ "$dirty" != "0" ]]; then
    echo "ci-local: note: $dirty uncommitted change(s) in the tree are not part of the branch these gates read"
  fi
  echo "ci-local: gates: ${plan[*]}"
  if [[ -n "$release_reason" ]]; then
    echo "ci-local: test-release gate runs ($release_reason)"
  else
    echo 'ci-local: test-release gate skipped (only unrelated paths changed)'
  fi
  if (( run_readme )); then
    echo "ci-local: readme gate runs ($readme_reason)"
  else
    echo "ci-local: readme gate skipped ($readme_reason)"
  fi
  if (( dry_run )); then
    echo "ci-local: dry run, nothing executed"
    return 0
  fi

  local -a results
  results=()
  local failed=0 gate started elapsed status
  for gate in "${plan[@]}"; do
    started=$(date +%s)
    status="pass"
    echo
    echo "── ci-local: $gate ──"
    if ! ci_local_run_gate "$gate" "$base" "${go_files[@]:-}" -- "${go_packages[@]:-}"; then
      status="FAIL"
      failed=1
    fi
    elapsed=$(( $(date +%s) - started ))
    results+=("$(printf '%-10s %-4s %4ss' "$gate" "$status" "$elapsed")")
    if [[ "$status" == "FAIL" ]] && (( ! keep_going )); then
      break
    fi
  done

  echo
  if (( ! failed )); then
    local final_snapshot
    if ! final_snapshot="$(python3 "$CI_LOCAL_SCRIPT_DIR/ci-unit-queue.py" snapshot)" || [[ "$final_snapshot" != "$unit_snapshot" ]]; then
      echo 'ci-local: stale checks — the checkout changed during validation' >&2
      failed=1
    fi
  fi
  echo "ci-local summary · $((SECONDS - begin))s end to end (including queue)"
  printf '  %s\n' "${results[@]}"
  if (( failed )); then
    echo "ci-local: FAILED — fix the gate above and run again"
    return 1
  fi
  echo "ci-local: all gates passed"
  return 0
}

# ci_local_run_gate runs one gate. Arguments: gate, base, changed Go files…,
# "--", changed Go packages….
ci_local_run_gate() {
  local gate="$1" base="$2"
  local -a managed=(python3 -B "$CI_LOCAL_SCRIPT_DIR/local_cache.py" run)
  shift 2
  local -a go_files go_packages
  go_files=()
  while (( $# )) && [[ "$1" != "--" ]]; do
    [[ -n "$1" ]] && go_files+=("$1")
    shift
  done
  [[ "${1:-}" == "--" ]] && shift
  go_packages=()
  while (( $# )); do
    [[ -n "$1" ]] && go_packages+=("$1")
    shift
  done

  case "$gate" in
    gofmt)
      if (( ! ${#go_files[@]} )); then
        echo "no Go files changed"
        return 0
      fi
      # CI formats with the Go that go.mod pins; a newer local gofmt aligns
      # some literals differently and would pass what CI rejects.
      local unformatted gofmt_bin
      gofmt_bin="$("$CI_LOCAL_SCRIPT_DIR/go-toolchain-gofmt.sh")" || return 1
      unformatted="$("$gofmt_bin" -l "${go_files[@]}")" || return 1
      if [[ -n "$unformatted" ]]; then
        echo "gofmt would change:"
        printf '  %s\n' "$unformatted"
        return 1
      fi
      echo "gofmt clean"
      ;;
    vet)
      if (( ! ${#go_packages[@]} )); then
        echo "no Go packages changed"
        return 0
      fi
      "${managed[@]}" go vet "${go_packages[@]}"
      ;;
    wails-modes)
      "${managed[@]}" make check-wails-modes
      ;;
    test-release)
      make test-release
      ;;
    character-assets)
      [[ -d node_modules ]] || npm ci || return 1
      npm run test:character-assets
      ;;
    lint-new)
      command -v golangci-lint >/dev/null || {
        echo "golangci-lint is not installed: https://golangci-lint.run/usage/install/" >&2
        return 1
      }
      "${managed[@]}" make lint-new LINT_BASE="$base"
      ;;
    build)
      # CI's target and flags. The binary goes to a throwaway directory, so a
      # demo server running from this checkout's bin/ keeps its own.
      local build_dir build_status=0
      build_dir="$(mktemp -d "${TMPDIR:-/tmp}/ori-ci-local-build.XXXXXX")" || return 1
      make build BUILD_DIR="$build_dir" || build_status=$?
      rm -rf "$build_dir"
      return "$build_status"
      ;;
    pr-unit-tests | unit-tests)
      # Full runs keep CI's canonical coverage flags and reporting.
      # A caller's hosted-runner scope or shard must not narrow the local gate.
      local queue_workers
      queue_workers="$(ci_local_unit_parallel)" || return 2
      local cache="${ORI_UNIT_TEST_CACHE:-1}"
      local race_skip pattern
      race_skip="$(ci_local_race_skip)" || return 2
      local race_note="ci-local: SQLite's own code is race-instrumented too (ORI_UNIT_RACE_SQLITE=1)"
      if [[ -n "$race_skip" ]]; then
        race_note="ci-local: SQLite's own code runs without race instrumentation (ORI_UNIT_RACE_SQLITE=1 instruments it, as CI does)"
      fi
      local trimpath
      trimpath="$(ci_local_trimpath)" || return 2
      local trimpath_note='ci-local: packages keep their full source paths (ORI_UNIT_TRIMPATH=0), so this checkout compiles its own copy'
      if [[ "$trimpath" == 1 ]]; then
        trimpath_note="ci-local: packages compile with -trimpath, so worktrees holding the same code share Go's build cache (ORI_UNIT_TRIMPATH=0 keeps full source paths)"
      fi
      if [[ "$gate" == pr-unit-tests ]]; then
        # Use the fetched base's policy, not a classifier edited by this PR.
        # A failed planner is uncertainty; a failed *test* must stop the gate.
        local selection package
        if selection="$(git show "$base:scripts/pr-unit-scope.py" | python3 - local-plan "$base")"; then
          case "$selection" in
            docs | frontend | devtools) return 0 ;;
            full) ;;
            affected$'\n'*)
              if [[ ! "$cache" =~ ^[01]$ ]]; then
                echo 'ci-local: invalid unit cache setting' >&2
                return 2
              fi
              local -a args=()
              [[ "$cache" == 1 ]] || args+=(-count=1)
              echo "$race_note"
              for pattern in $race_skip; do
                args+=("-gcflags=$pattern=-race=false")
              done
              echo "$trimpath_note"
              [[ "$trimpath" == 0 ]] || args+=(-trimpath)
              while IFS= read -r package; do
                args+=("$package")
                echo "  $package"
              done <<< "${selection#*$'\n'}"
              local queue_kind=short
              ci_local_with_unit_lock env ORI_CI_LOCAL_UNIT_SANDBOX=1 bash -c '
                exec ./scripts/run-test-command.sh go test -short -race -timeout 30m -p "$ORI_UNIT_TEST_PARALLEL" "$@"
              ' affected "${args[@]}"
              return $? ;;
            *) echo 'ci-local: unit scope full — unrecognized classifier output' ;;
          esac
        else
          echo 'ci-local: unit scope full — could not determine PR scope'
        fi
      fi
      echo "ci-local: unit tests request up to $queue_workers packages at a time (ORI_UNIT_TEST_PARALLEL overrides)"
      if [[ "$cache" == 1 ]]; then
        echo "ci-local: unchanged packages come back from Go's test cache (ORI_UNIT_TEST_CACHE=0 reruns every package, as CI does)"
      else
        echo "ci-local: every package reruns (ORI_UNIT_TEST_CACHE=$cache)"
      fi
      echo "$race_note"
      echo "$trimpath_note"
      ci_local_with_unit_lock env ORI_CI_LOCAL_UNIT_SANDBOX=1 RUNNER_OS= ORI_UNIT_SHARD= ORI_UNIT_SHARD_COUNT= \
        ORI_UNIT_TEST_CACHE="$cache" ORI_UNIT_RACE_SKIP="$race_skip" ORI_UNIT_TRIMPATH="$trimpath" \
        ./scripts/run-unit-tests.sh
      ;;
    test-unit)
      case "$quick_scope" in
        docs|frontend|devtools) echo "No Go units required for $quick_scope changes"; return 0 ;;
        affected|full) ;;
        *) return 1 ;;
      esac
      local queue_kind=full
      if [[ "$quick_scope" == affected ]]; then queue_kind=short; fi
      local queue_workers
      queue_workers="$(ci_local_unit_parallel)" || return 2
      local -a flags=(-short)
      [[ "${ORI_UNIT_TEST_CACHE:-1}" != 0 ]] || flags+=(-count=1)
      ci_local_with_unit_lock env ORI_CI_LOCAL_UNIT_SANDBOX=1 bash -c '
        exec ./scripts/run-test-command.sh go test -p "$ORI_UNIT_TEST_PARALLEL" "$@"
      ' quick "${flags[@]}" "${quick_packages[@]}"
      ;;
    devtools)
      make test-devtools
      ;;
    test-js)
      make test-js
      ;;
    lint-js)
      [[ -d node_modules ]] || npm ci || return 1
      npm run lint
      ;;
    format-js)
      [[ -d node_modules ]] || npm ci || return 1
      npm run format:check
      ;;
    gosec-new)
      local gosec_bin
      gosec_bin="$(ci_local_gosec_bin)" || return 1
      GOSEC_BIN="$gosec_bin" "${managed[@]}" ./scripts/smoke.sh gosec-new "$base"
      ;;
    readme)
      python3 -B "$CI_LOCAL_SCRIPT_DIR/local_cache.py" readme || return 1
      [[ -d node_modules ]] || npm ci || return 1
      if ! npx --no-install playwright --version >/dev/null 2>&1; then
        echo "Playwright is not installed; the README capture needs it: npm ci && npx playwright install chromium" >&2
        return 1
      fi
      npm run readme:test || return 1
      make readme-check || return 1
      local run_id="ci-local-$(date +%s)"
      local captured=0
      if bash scripts/readme-refresh.sh capture --run-id "$run_id"; then
        captured=1
      fi
      bash scripts/readme-refresh.sh cleanup --run-id "$run_id" >/dev/null 2>&1 || true
      (( captured )) || return 1
      git diff --exit-code -- README.md docs/images docs/readme-screenshots.json
      ;;
    *)
      echo "ci-local: unknown gate $gate" >&2
      return 2
      ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  ci_local_main "$@"
fi
