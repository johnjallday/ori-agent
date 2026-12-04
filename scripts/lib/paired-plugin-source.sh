# Sourced by the candidate harnesses (reaper-demo.sh, music-home-demo.sh).
#
# ori_paired_plugin_source <ori-root> <plugin-id>
#
# The plugin worktree this feature's task list pairs with it (its
# `Paired plugins:` line), for a harness to use as the candidate source when no
# flag or environment variable names one. The path comes from the project
# adapter's own read-only plan (docs/devtools.md, Paired plugin worktrees), so
# there is no second list of plugin paths here. Only a feature worktree on
# feature/<its folder name> pairs anything; the shared dev checkout never does.
#
# Prints the path and returns 0 when the worktree is prepared. Prints nothing
# and returns 0 when the plan does not pair the plugin, or the adapter predates
# the action. Returns 1 with the reason on stderr when the plan pairs it but its
# worktree is not prepared, or the Paired plugins line cannot be read.
ori_paired_plugin_source() {
	local root="$1" plugin="$2" feature listing status=0 line state rest id tree note
	feature="$(basename -- "$root")"
	[[ -f "$root/.git" && -f "$root/scripts/devtools-project.sh" ]] || return 0
	[[ "$(git -C "$root" branch --show-current 2>/dev/null)" == "feature/$feature" ]] || return 0
	listing="$(HERDR_DEVFLOW_REPO_ROOT="$root" zsh -f "$root/scripts/devtools-project.sh" \
		v1 plugin-worktrees plan "$root" "$feature" 2>&1)" || status=$?
	if [[ "$status" == 2 ]]; then
		return 0
	elif [[ "$status" != 0 ]]; then
		printf 'cannot read the Paired plugins line of tasks/tasks-%s.md: %s\n' "$feature" "$listing" >&2
		return 1
	fi
	while IFS= read -r line; do
		state="${line%%$'\t'*}"
		rest="${line#*$'\t'}"
		id="${rest%%$'\t'*}"
		rest="${rest#*$'\t'}"
		tree="${rest%%$'\t'*}"
		note="${rest#*$'\t'}"
		[[ "$id" == "$plugin" ]] || continue
		if [[ "$state" == ready ]]; then
			printf '%s\n' "$tree"
			return 0
		fi
		printf "tasks/tasks-%s.md pairs %s, but its worktree %s is not prepared (%s)\n" \
			"$feature" "$plugin" "$tree" "$note" >&2
		return 1
	done <<<"$listing"
	return 0
}
