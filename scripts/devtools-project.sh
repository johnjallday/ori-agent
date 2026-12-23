#!/bin/zsh
# Versioned, Ori-specific adapter. Never installs or selects the companion.
# No errexit: provisioning intentionally preserves legacy best-effort helpers.
setopt pipefail
source "${0:A:h}/lib/devtools-selector.sh" || exit 2
source "${0:A:h}/lib/devtools-project.zsh" || exit 2
root="$(ori_devtools_anchor "${0:A:h:h}")" || exit 2
if [[ "${1:-}" != v1 ]]; then
  print -u2 -- 'Usage: devtools-project.sh v1 provision|plugin-permissions|plugin-worktrees|builder-scope|demo|pre-pr|post-push|demo-sandboxes [arguments]'
  exit 2
fi
action="${2:-}"
shift 2 || exit 2
case "$action" in
  provision)
    [[ $# == 2 ]] || exit 2
    dev="$1" mode="$2"
    # A companion that sends a mode this adapter does not know reads status 2
    # as an older checkout, so the refusal comes before anything is written.
    case "$mode" in inherit|acceptEdits|bypassPermissions) ;; *) print -u2 -- 'Invalid feature permission mode'; exit 2 ;; esac
    if [[ -n "$dev" ]]; then
      dev="$(ori_devtools_directory "$dev")" || exit 2
      common="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)" || exit 2
      dev_common="$(git -C "$dev" rev-parse --path-format=absolute --git-common-dir)" || exit 2
      [[ "${common:A}" == "${dev_common:A}" ]] || { print -u2 -- 'Provisioning source belongs to a different Git repository'; exit 2; }
    fi
    ori_devtools_provision "$root" "$dev" "$mode"
    ;;
  plugin-permissions)
    [[ $# == 0 && -f "$root/.git" && "$(git -C "$root" branch --show-current)" == "feature/${root:t}" ]] || {
      print -u2 -- 'Run plugin-permissions in the matching Ori feature worktree'; exit 2
    }
    # Prepare what the feature's own plan names, then grant what verifies,
    # even when another named plugin could not be prepared.
    prepared=0
    python3 "$root/scripts/lib/plugin-worktrees.py" prepare "$root" "${root:t}" --readable || prepared=1
    # An existing profile keeps its mode; a missing one is created without one.
    python3 "$root/scripts/lib/feature-claude-profile.py" "$root" "$root" inherit || exit $?
    exit "$prepared"
    ;;
  plugin-worktrees)
    [[ "${1:-}" != scope ]] || { print -u2 -- 'Use builder-scope <plan-root> <feature>'; exit 1; }
    ori_devtools_plugin_worktrees "$root" "$@"
    ;;
  builder-scope)
    # The one verified plugin list for every builder kind. An older adapter
    # answers 2 here, which keeps the companion on single-worktree scope.
    ori_devtools_plugin_worktrees "$root" scope "$@"
    ;;
  demo)
    (( $# <= 1 )) || exit 2
    ori_devtools_demo "$root" "${1:-8931}"
    ;;
  demo-sandboxes)
    [[ $# == 1 && ( "$1" == list || "$1" == remove ) ]] || exit 2
    ori_devtools_demo_sandboxes "$root" "$1"
    ;;
  pre-pr)
    (( $# == 0 )) || exit 2
    cd "$root" || exit 2
    [[ -f Makefile && -s Makefile && -f scripts/ci-local.sh && -s scripts/ci-local.sh ]] || {
      print -u2 -- 'Missing target CI gate; refusing pre-PR success'
      exit 2
    }
    # A dry run, shortened plan or inherited make -n/-i can exit zero without
    # validating the PR. Only additive options may cross the delivery boundary.
    extra=(${=CI_LOCAL_ARGS})
    for arg in "${extra[@]}"; do
      case "$arg" in
        --readme|--keep-going) ;;
        *) print -u2 -- "Unsupported CI_LOCAL_ARGS for wt pr: $arg"; exit 2 ;;
      esac
    done
    unset MAKEFLAGS MFLAGS GNUMAKEFLAGS MAKEFILES MAKEOVERRIDES
    delivery_tip() {
      local changes
      changes="$(git status --porcelain --untracked-files=normal)" || return 1
      [[ -z "$changes" ]] || { print -u2 -- 'Commit or set aside local changes before wt pr'; return 1; }
      git symbolic-ref -q HEAD && git rev-parse --verify HEAD
    }
    tip="$(delivery_tip)" || exit 1
    ori_devtools_local_gate_forget "$root"
    # Override persistent or inherited -run, -skip, -exec and similar Go
    # filters. A shortened test run cannot certify this checkout.
    GOFLAGS=-mod=readonly CI_LOCAL_ARGS="${extra[*]}" ORI_CI_LOCAL_DELIVERY=1 \
      ORI_CI_LOCAL_PR_UNITS="${ORI_CI_LOCAL_PR_UNITS:-1}" make ci-local || exit $?
    current="$(delivery_tip)" && [[ "$current" == "$tip" ]] || {
      print -u2 -- 'Stale pre-push checks: the branch, commit or worktree changed. Run wt pr again.'
      exit 1
    }
    # The tip is "<ref>\n<commit>". post-push reports this once it is pushed.
    ori_devtools_local_gate_passed "$root" "${tip##*$'\n'}"
    ;;
  post-push)
    (( $# == 0 )) || exit 1
    ori_devtools_post_push "$root"
    ;;
  *) print -u2 -- "Unknown project adapter action: $action"; exit 2 ;;
esac
