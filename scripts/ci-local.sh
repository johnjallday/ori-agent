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
#   lint-new    make lint-new: golangci-lint ratcheted against the base, as CI's Lint
#   pr-unit-tests  wt pr requests CI's dev-PR scope (ORI_CI_LOCAL_PR_UNITS=1):
#               skip units for reviewed docs/devtools paths, race-test affected
#               packages, or fall back to unit-tests. Set 0 to force full units.
#   unit-tests  CI's canonical scripts/run-unit-tests.sh, with the full package
#               scope, race detector and atomic coverage (not make test, which
#               also runs suites CI does not gate on). --quick uses affected
#               or full short units on branch and working changes. One full
#               run at a time per machine: a lock in $TMPDIR queues other
#               worktrees' gates (ORI_CI_LOCAL_LOCK=0 turns the queue off), and
#               half the CPUs' worth of packages run at once
#               (ORI_UNIT_TEST_PARALLEL=N overrides). The heaviest packages
#               start first, and packages whose inputs did not change come
#               back from Go's test cache (ORI_UNIT_TEST_CACHE=0 reruns every
#               package, as CI does; use it when chasing a flake)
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
  sed -n '2,32p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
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
    if ! GOBIN="$dir" GOFLAGS=-mod=mod go install "github.com/securego/gosec/v2/cmd/gosec@v${GOSEC_VERSION}" >&2; then
      echo "Could not install gosec ${GOSEC_VERSION}. Install it by hand: GOBIN=$dir go install github.com/securego/gosec/v2/cmd/gosec@v${GOSEC_VERSION}" >&2
      return 1
    fi
  fi
  printf '%s\n' "$bin"
}

# The full unit-test gate is the one heavy step: a -race run over every package.
# Two at once on one machine starve each other's tests past their deadlines (a
# package's 30m alarm, a child process's 20s), so the gate holds a machine-wide
# lock and later worktrees queue behind it. The lock is a symlink whose target
# records the owner, so taking it and saying who holds it are one atomic step:
#   pid|start time|epoch|HH:MM|branch|worktree
ci_local_unit_lock_path() {
  local dir="${ORI_CI_LOCAL_LOCK_DIR:-${TMPDIR:-/tmp}}"
  printf '%s/ori-ci-local-unit-tests.lock\n' "${dir%/}"
}

# ci_local_process_started prints when a process started, or nothing when it
# is gone. Comparing it, not just the pid, keeps a reused pid from looking like
# the owner.
ci_local_process_started() {
  local started=""
  read -r started < <(ps -o lstart= -p "$1" 2>/dev/null) || true
  printf '%s\n' "$started"
}

# ci_local_unit_lock_acquire waits until this process holds the unit-test lock,
# clearing a lock whose gate is gone.
ci_local_unit_lock_acquire() {
  local lock started mine record pid owner_started clock branch worktree
  lock="$(ci_local_unit_lock_path)"
  started="$(ci_local_process_started "$$")"
  if [[ -z "$started" ]]; then
    echo "ci-local: cannot read process start times with ps; unit tests run without the machine-wide lock"
    return 0
  fi
  mine="$$|$started|$(date +%s)|$(date +%H:%M)|$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)|$PWD"
  local poll="${ORI_CI_LOCAL_LOCK_POLL:-15}" queued_at=$SECONDS reported_at=$SECONDS last_owner="" misses=0
  while ! ln -sn "$mine" "$lock" 2>/dev/null; do
    if ! record="$(readlink "$lock" 2>/dev/null)"; then
      # Released between ln and readlink: try again straight away. Missing
      # again and again means the lock cannot be created at all.
      misses=$(( misses + 1 ))
      if (( misses >= 3 )); then
        echo "ci-local: cannot create $lock; unit tests run without the machine-wide lock"
        return 0
      fi
      continue
    fi
    misses=0
    IFS='|' read -r pid owner_started _ clock branch worktree <<<"$record"
    if [[ "$pid" == "$$" && "$owner_started" == "$started" ]]; then
      return 0
    fi
    if [[ -z "$owner_started" || "$(ci_local_process_started "$pid")" != "$owner_started" ]]; then
      # Its gate crashed or was killed. Clear it only if nobody replaced it
      # since it was read.
      if [[ "$(readlink "$lock" 2>/dev/null)" == "$record" ]]; then
        rm -f "$lock"
        echo "ci-local: cleared a unit-test lock left by ${worktree##*/} ($branch); its gate (pid $pid) is gone"
      fi
      continue
    fi
    if [[ "$record" != "$last_owner" ]]; then
      echo "ci-local: unit tests queued behind ${worktree##*/} ($branch), running since $clock (pid $pid); checking every ${poll}s"
      last_owner="$record"
      reported_at=$SECONDS
    elif (( SECONDS - reported_at >= 300 )); then
      echo "ci-local: still queued behind ${worktree##*/} ($branch), $(( (SECONDS - queued_at) / 60 ))m so far"
      reported_at=$SECONDS
    fi
    sleep "$poll"
  done
  if [[ -n "$last_owner" ]]; then
    echo "ci-local: waited $(( (SECONDS - queued_at) / 60 ))m $(( (SECONDS - queued_at) % 60 ))s for the unit-test lock"
  fi
}

# ci_local_unit_lock_release removes the unit-test lock if this process holds
# it, and leaves anyone else's alone.
ci_local_unit_lock_release() {
  local lock record pid owner_started rest
  lock="$(ci_local_unit_lock_path)"
  record="$(readlink "$lock" 2>/dev/null)" || return 0
  IFS='|' read -r pid owner_started rest <<<"$record"
  if [[ "$pid" == "$$" && -n "$owner_started" && "$owner_started" == "$(ci_local_process_started "$$")" ]]; then
    rm -f "$lock"
  fi
}

# ci_local_with_unit_lock runs a command holding the unit-test lock, unless
# ORI_CI_LOCAL_LOCK=0 turns the queue off.
ci_local_with_unit_lock() {
  if [[ "${ORI_CI_LOCAL_LOCK:-1}" == "0" ]]; then
    "$@"
    return
  fi
  ci_local_unit_lock_acquire
  local status=0
  "$@" || status=$?
  ci_local_unit_lock_release
  return "$status"
}

# ci_local_unit_parallel prints how many packages the local unit gate tests at
# once: half the CPUs, at least two. Go's default runs one -race binary per CPU,
# each with a thread per CPU, which on its own oversubscribes a laptop.
ci_local_unit_parallel() {
  local cpus
  cpus="$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
  [[ "$cpus" =~ ^[1-9][0-9]*$ ]] || cpus=4
  if (( cpus / 2 > 2 )); then
    printf '%s\n' "$(( cpus / 2 ))"
  else
    printf '2\n'
  fi
}

ci_local_main() {
  local quick=0 readme="auto" base="origin/dev" keep_going=0 fetch=1 dry_run=0 arg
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

  local unit_gate=unit-tests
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

  # The plan: one line per gate, in order.
  local -a plan
  plan=("gofmt" "vet" "wails-modes" "lint-new")
  if (( quick )); then plan+=("test-unit"); else plan+=("$unit_gate"); fi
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
  if (( run_readme )); then
    echo "ci-local: readme gate runs ($readme_reason)"
  else
    echo "ci-local: readme gate skipped ($readme_reason)"
  fi
  if (( dry_run )); then
    echo "ci-local: dry run, nothing executed"
    return 0
  fi

  # An interrupted or failed run must not leave other worktrees queued behind it.
  trap 'ci_local_unit_lock_release' EXIT
  trap 'ci_local_unit_lock_release; exit 130' INT
  trap 'ci_local_unit_lock_release; exit 143' TERM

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
  echo "ci-local summary"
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
      go vet "${go_packages[@]}"
      ;;
    wails-modes)
      make check-wails-modes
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
      make lint-new LINT_BASE="$base"
      ;;
    pr-unit-tests | unit-tests)
      # Full runs keep CI's canonical coverage flags and reporting.
      # A caller's hosted-runner scope or shard must not narrow the local gate.
      local parallel="${ORI_UNIT_TEST_PARALLEL:-$(ci_local_unit_parallel)}"
      local cache="${ORI_UNIT_TEST_CACHE:-1}"
      if [[ "$gate" == pr-unit-tests ]]; then
        # Use the fetched base's policy, not a classifier edited by this PR.
        # A failed planner is uncertainty; a failed *test* must stop the gate.
        local selection package
        if selection="$(git show "$base:scripts/pr-unit-scope.py" | python3 - local-plan "$base")"; then
          case "$selection" in
            docs | devtools) return 0 ;;
            full) ;;
            affected$'\n'*)
              if [[ ! "$parallel" =~ ^[1-9][0-9]*$ || ! "$cache" =~ ^[01]$ ]]; then
                echo 'ci-local: invalid unit parallelism or cache setting' >&2
                return 2
              fi
              local -a args=(-short -race -timeout 30m -p "$parallel")
              [[ "$cache" == 1 ]] || args+=(-count=1)
              while IFS= read -r package; do
                args+=("$package")
                echo "  $package"
              done <<< "${selection#*$'\n'}"
              ci_local_with_unit_lock env ORI_CI_LOCAL_UNIT_SANDBOX=1 ./scripts/run-test-command.sh go test "${args[@]}"
              return $? ;;
            *) echo 'ci-local: unit scope full — unrecognized classifier output' ;;
          esac
        else
          echo 'ci-local: unit scope full — could not determine PR scope'
        fi
      fi
      echo "ci-local: unit tests run $parallel packages at a time (ORI_UNIT_TEST_PARALLEL overrides)"
      if [[ "$cache" == 1 ]]; then
        echo "ci-local: unchanged packages come back from Go's test cache (ORI_UNIT_TEST_CACHE=0 reruns every package, as CI does)"
      else
        echo "ci-local: every package reruns (ORI_UNIT_TEST_CACHE=$cache)"
      fi
      ci_local_with_unit_lock env ORI_CI_LOCAL_UNIT_SANDBOX=1 RUNNER_OS= ORI_UNIT_SHARD= ORI_UNIT_SHARD_COUNT= \
        ORI_UNIT_TEST_PARALLEL="$parallel" ORI_UNIT_TEST_CACHE="$cache" ./scripts/run-unit-tests.sh
      ;;
    test-unit)
      case "$quick_scope" in
        docs|frontend|devtools) echo "No Go units required for $quick_scope changes"; return 0 ;;
        affected|full) ;;
        *) return 1 ;;
      esac
      local -a flags=(-short -p "${ORI_UNIT_TEST_PARALLEL:-$(ci_local_unit_parallel)}")
      [[ "${ORI_UNIT_TEST_CACHE:-1}" != 0 ]] || flags+=(-count=1)
      ci_local_with_unit_lock env ORI_CI_LOCAL_UNIT_SANDBOX=1 ./scripts/run-test-command.sh go test "${flags[@]}" "${quick_packages[@]}"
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
      GOSEC_BIN="$gosec_bin" ./scripts/smoke.sh gosec-new "$base"
      ;;
    readme)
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
