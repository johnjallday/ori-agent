# Ori-owned project mechanics. Sourced by devtools-project.sh and its unit tests.
# Workflow Git creation, navigation, confirmation and delivery remain external.
function ori_devtools_provision {
  local target="$1" env_source="$2" mode="$3"
  # wt moves the plan after provisioning. Snapshot its local references
  # while the checklist and PRD are still together in the dev checkout.
  if [[ -n "$env_source" && -f "$target/.git" &&
        ( -f "$env_source/tasks/tasks-${target:t}.md" || -f "$env_source/tasks/prd-${target:t}.md" ) &&
        "$(git -C "$target" branch --show-current)" == "feature/${target:t}" ]]; then
    local helper="$target/scripts/lib/feature-prototypes.py"
    if [[ -f "$helper" ]]; then
      python3 "$helper" "$target" "$env_source" || return 1
    else
      print -u2 -- "Warning: cannot check prototype references without $helper"
    fi
  fi
  python3 "$target/scripts/lib/feature-claude-profile.py" "$target" "$env_source" "$mode" || return 2
  if [[ -f "$target/scripts/build-folder-picker.sh" ]]; then
    echo "Building folder picker in new worktree..."
    (cd "$target" && bash scripts/build-folder-picker.sh)
  fi
  if [[ -n "$env_source" && -f "$env_source/.env" && ! -e "$target/.env" ]]; then
    if cp -p "$env_source/.env" "$target/.env"; then
      echo "Copied .env from $env_source (untracked local secrets)."
    else
      echo "Warning: could not copy .env from $env_source; set secrets in $target/.env by hand."
    fi
  fi
  if [[ -f "$target/package.json" ]] && command -v npm >/dev/null 2>&1; then
    echo "Installing npm dependencies in new worktree..."
    (cd "$target" && npm install)
  fi
  # Preserve legacy best-effort picker/npm behavior, not a new Git rollback.
  return 0
}

# Paired plugin worktrees (docs/devtools.md, Preparation): plan, prepare and
# scope (the builder-scope action) read a plan root in this repository (dev at
# a start, the feature afterwards), list and remove read the feature
# worktree's own plan. Never returns 2, which the companion reads as an
# adapter without this action; every refusal here is 1.
function ori_devtools_plugin_worktrees {
  local root="$1" mode="${2:-}" plan_root common plan_common
  local helper="$root/scripts/lib/plugin-worktrees.py"
  case "$mode" in
    plan|prepare|scope)
      [[ $# == 4 ]] || { print -u2 -- 'Usage: plugin-worktrees plan|prepare <plan-root> <feature> | builder-scope <plan-root> <feature>'; return 1; }
      plan_root="$(ori_devtools_directory "$3")" || return 1
      common="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)" || return 1
      plan_common="$(git -C "$plan_root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
      [[ -n "$plan_common" && "${common:A}" == "${plan_common:A}" ]] || {
        print -u2 -- 'Plan root belongs to a different Git repository'
        return 1
      }
      python3 "$helper" "$mode" "$plan_root" "$4" || return 1
      ;;
    list|remove)
      [[ $# == 2 ]] || { print -u2 -- 'Usage: plugin-worktrees list|remove'; return 1; }
      # wt start only pairs plugins with a feature/<name> worktree; any other
      # checkout has none to list.
      [[ -f "$root/.git" && "$(git -C "$root" branch --show-current)" == "feature/${root:t}" ]] || return 0
      python3 "$helper" "$mode" "$root" || return 1
      ;;
    *)
      print -u2 -- 'Usage: plugin-worktrees plan|prepare <plan-root> <feature> | list | remove'
      return 1
      ;;
  esac
}

# The local gate on a Mac (docs/devtools.md, Local macOS gate). pre-pr leaves a
# one-line record of the commit it passed on, in the worktree's own Git
# directory so the checkout stays clean. Once wt pr has pushed that commit,
# post-push reports it to GitHub as a commit status, and CI's local-gate job
# reads the status and runs no hosted test for that pull request.
# scripts/ci keeps this name equal to the one .github/workflows/ci.yml reads.
ORI_LOCAL_GATE_CONTEXT=ci-local/macos

function ori_devtools_local_gate_record {
  local git_dir
  git_dir="$(git -C "$1" rev-parse --absolute-git-dir 2>/dev/null)" || return 1
  print -r -- "$git_dir/ori-local-gate"
}

# A gate that starts again says nothing about the commit until it has passed.
function ori_devtools_local_gate_forget {
  local record
  record="$(ori_devtools_local_gate_record "$1")" || return 0
  rm -f -- "$record"
}

# Only a Mac can stand in for the hosted jobs: Ori ships for the Mac alone.
function ori_devtools_local_gate_passed {
  local root="$1" commit="$2" record
  [[ "$(uname -s)" == Darwin ]] || return 0
  record="$(ori_devtools_local_gate_record "$root")" || return 0
  print -r -- "v1 $commit darwin/$(uname -m)" > "$record" 2>/dev/null || true
}

# Status 0: reported, or nothing to report (no gate ran here, it ran on another
# commit, or not on a Mac). Status 1: GitHub did not take it, the record stays
# for another try, and every hosted job runs as it always did. Never 2,
# which the companion reads as an adapter without this action.
function ori_devtools_post_push {
  local root="$1" record version="" commit="" platform="" head
  record="$(ori_devtools_local_gate_record "$root")" || return 0
  [[ -f "$record" ]] || return 0
  read -r version commit platform < "$record"
  head="$(git -C "$root" rev-parse --verify HEAD 2>/dev/null)"
  if [[ "$version" != v1 || -z "$head" || "$commit" != "$head" || "$platform" != darwin/* ]]; then
    rm -f -- "$record"
    return 0
  fi
  if ! (cd "$root" && gh api --silent --method POST "repos/{owner}/{repo}/statuses/$commit" \
      -f state=success -f context="$ORI_LOCAL_GATE_CONTEXT" \
      -f description="make ci-local passed on this commit ($platform, wt pr)"); then
    print -u2 -- "The local macOS gate was not recorded on GitHub, so its own macOS job runs for ${commit[1,9]}."
    return 1
  fi
  rm -f -- "$record"
  print -r -- "Recorded the local macOS gate on ${commit[1,9]}: GitHub runs no hosted test for this commit, or only its Linux jobs when the change touches how GitHub builds and tests."
}

# The legacy function name is retained only here for the product-owned tests.
function wt_demo_codex_env {
  typeset -ga WT_DEMO_CODEX_ENV=()
  typeset -g WT_DEMO_CODEX_NOTE=""
  if [[ "${ORI_DEMO_NO_CODEX:-0}" == "1" ]]; then
    WT_DEMO_CODEX_ENV=(-u CODEX_HOME)
    WT_DEMO_CODEX_NOTE="Codex:        off (ORI_DEMO_NO_CODEX=1)"
    return 0
  fi
  local codex_home="${CODEX_HOME:-$HOME/.codex}"
  if [[ -d "$codex_home" ]]; then
    WT_DEMO_CODEX_ENV=("CODEX_HOME=$codex_home")
    WT_DEMO_CODEX_NOTE="Codex:        $codex_home (your Codex login; ORI_DEMO_NO_CODEX=1 isolates it)"
  fi
  return 0
}

# A demo sandbox records the worktree that made it, so `wt done` can offer to
# remove that worktree's leftovers (a killed `wt demo`, or any
# scripts/demo-server.sh run, which never removes its own) without touching
# another session's. A sandbox that already has a record keeps it.
typeset -g ORI_DEMO_OWNER_FILE=.ori-demo-owner

function ori_devtools_mark_demo_sandbox {
  local sandbox="$1" owner="$2" record="$1/$ORI_DEMO_OWNER_FILE"
  [[ -e "$record" || -L "$record" ]] && return 0
  print -r -- "worktree=$owner" > "$record"
}

# The owner a sandbox records: the worktree path, "" when it has no record, or
# "?" when the record is not a plain file this code wrote.
function ori_devtools_demo_sandbox_owner {
  local record="$1/$ORI_DEMO_OWNER_FILE" line
  if [[ ! -e "$record" && ! -L "$record" ]]; then
    print -r -- ""
    return 0
  fi
  if [[ -L "$record" || ! -f "$record" ]]; then
    print -r -- "?"
    return 0
  fi
  IFS= read -r line < "$record" || [[ -n "$line" ]] || line=""
  if [[ "$line" == worktree=/* ]]; then
    print -r -- "${line#worktree=}"
  else
    print -r -- "?"
  fi
}

# `list` prints one "<kind><TAB><path>" line per ori-demo.* directory directly
# in $TMPDIR:
#   owned     made by this worktree, and no process is running from it
#   in-use    made by this worktree, but some process's working directory is
#             inside it (a demo server still running), or that cannot be told
#   unmarked  no owner record (made before sandboxes had one), and idle
# Another worktree's sandboxes, symlinks and malformed records are never
# listed. `remove` deletes exactly the `owned` ones, checking each again, and
# prints "removed" or "failed" lines. Nothing else is ever removed.
function ori_devtools_demo_sandboxes {
  local root="$1" mode="$2" parent
  [[ "$mode" == list || "$mode" == remove ]] || return 2
  parent="$(cd "${TMPDIR:-/tmp}" 2>/dev/null && pwd -P)" || {
    print -u2 -- "Could not resolve the demo temporary directory"
    return 1
  }
  [[ "$parent" == /?* ]] || {
    print -u2 -- "Refusing to scan unsafe temporary directory: $parent"
    return 1
  }

  # A demo server runs with its sandbox as its working directory, so the
  # working directories of every process show which sandboxes are in use.
  # Without lsof, or with no answer from it, none can be shown idle.
  local -a cwds
  local line known=0
  if command -v lsof >/dev/null 2>&1; then
    for line in "${(@f)$(lsof -w -d cwd -Fn 2>/dev/null)}"; do
      [[ "$line" == n/* ]] && cwds+=("${line#n}")
    done
    (( ${#cwds} )) && known=1
  fi

  local dir owner cwd busy failed=0
  for dir in "$parent"/ori-demo.*(N/); do
    [[ -L "$dir" ]] && continue
    owner="$(ori_devtools_demo_sandbox_owner "$dir")"
    [[ "$owner" == "$root" || -z "$owner" ]] || continue
    busy=$(( ! known ))
    for cwd in "${cwds[@]}"; do
      if [[ "$cwd" == "$dir" || "$cwd" == "$dir"/* ]]; then
        busy=1
        break
      fi
    done
    if [[ -z "$owner" ]]; then
      if [[ "$mode" == list ]] && (( ! busy )); then
        print -r -- $'unmarked\t'"$dir"
      fi
      continue
    fi
    if (( busy )); then
      [[ "$mode" == list ]] && print -r -- $'in-use\t'"$dir"
      continue
    fi
    if [[ "$mode" == list ]]; then
      print -r -- $'owned\t'"$dir"
    elif rm -rf -- "$dir"; then
      print -r -- $'removed\t'"$dir"
    else
      print -r -- $'failed\t'"$dir"
      failed=1
    fi
  done
  return "$failed"
}

function ori_devtools_demo {
  local demo_root="$1" demo_port="${2:-8931}"
  echo "Building $demo_root ..."
  (cd "$demo_root" && python3 -B scripts/local_cache.py run go build -trimpath -o bin/ori-agent ./cmd/server) || return 1
  if [[ "${ORI_DEMO_SPLIT_PROFILE:-0}" == 1 && -n "${WORKSPACE_DIR:-}" ]]; then
    echo "Split profile requires no WORKSPACE_DIR." >&2
    return 2
  fi
  local demo_parent
  demo_parent="$(cd "${TMPDIR:-/tmp}" 2>/dev/null && pwd -P)" || {
    echo "Could not resolve the demo temporary directory"
    return 1
  }
  local demo_dir
  demo_dir="$(mktemp -d "$demo_parent/ori-demo.XXXXXX")" || return 1
  if [[ "${ORI_KEEP_DEMO_SANDBOX:-0}" != 1 ]]; then
    source "$demo_root/scripts/lib/local-scratch.sh" || return 1
    ori_hold_scratch "$demo_dir" new "$demo_root/scripts/local_cache.py" || return 1
  fi
  ori_devtools_mark_demo_sandbox "$demo_dir" "$demo_root" ||
    echo "Warning: could not record this worktree in $demo_dir; wt done will not offer to remove it."
  echo "Demo sandbox: $demo_dir   (removed automatically on exit)"
  echo "Branch:       $(git -C "$demo_root" branch --show-current)"
  echo "URL:          http://localhost:$demo_port   (Ctrl-C to stop)"
  wt_demo_codex_env
  [[ -z "$WT_DEMO_CODEX_NOTE" ]] || echo "$WT_DEMO_CODEX_NOTE"
  # Match demo-server.sh. Files deliberately rejects roots inside app data.
  local demo_home="$demo_dir" demo_data="$demo_dir"
  if [[ "${ORI_DEMO_SPLIT_PROFILE:-0}" == 1 ]]; then
    demo_home="$demo_dir/home"
    demo_data="$demo_dir/data"
    mkdir -m 700 "$demo_home" "$demo_data" || return 1
  fi
  local demo_status=0
  local -a reset_launch_args=()
  [[ "${ORI_DEMO_MANAGED_RESTART:-0}" != "1" ]] || reset_launch_args=(-managed-restart)
  {
    if [[ "${ORI_DEMO_OPEN:-0}" == "1" ]]; then
      (cd "$demo_dir" && env -u NO_BROWSER "${WT_DEMO_CODEX_ENV[@]}" HOME="$demo_home" XDG_CONFIG_HOME="$demo_home/.config" ORI_DATA_DIR="$demo_data" PORT="$demo_port" ORI_NO_DESKTOP_OPEN=1 "$demo_root/bin/ori-agent" "${reset_launch_args[@]}") || demo_status=$?
    else
      (cd "$demo_dir" && env "${WT_DEMO_CODEX_ENV[@]}" HOME="$demo_home" XDG_CONFIG_HOME="$demo_home/.config" ORI_DATA_DIR="$demo_data" PORT="$demo_port" NO_BROWSER=1 ORI_NO_DESKTOP_OPEN=1 "$demo_root/bin/ori-agent" "${reset_launch_args[@]}") || demo_status=$?
    fi
  } always {
    if [[ "${ORI_KEEP_DEMO_SANDBOX:-0}" == "1" ]]; then
      echo "Demo sandbox preserved: $demo_dir"
    else
      case "$demo_dir" in
        "$demo_parent"/ori-demo.*)
          rm -rf -- "$demo_dir" || {
            echo "Failed to remove demo sandbox: $demo_dir"
            [[ "$demo_status" -ne 0 ]] || demo_status=1
          }
          ;;
        *)
          echo "Refusing to remove unexpected demo sandbox: $demo_dir"
          [[ "$demo_status" -ne 0 ]] || demo_status=1
          ;;
      esac
    fi
  }
  return "$demo_status"
}
