# Sourced by bash and zsh. Only pass "new" immediately after creating a private
# directory. Kept demos and caller-provided sandboxes are never enrolled.
# FD 8 holds a baseline build, FD 9 the current sandbox. The shell and its
# children retain them until exit, or until the next spec takes its own FD 9.
ori_hold_scratch() {
	local scratch="$1" mode="$2" tool="$3"
	if [[ "$mode" == new ]]; then
		(set -C; printf 'ori-disposable-v1\n' > "$scratch/.ori-expire-v1") || return 1
	fi
	[[ -f "$scratch/.ori-expire-v1" && ! -L "$scratch/.ori-expire-v1" ]] || return 1
	exec 9< "$scratch/.ori-expire-v1" || return 1
	python3 -B "$tool" hold "$scratch" <&9
}

# Cache only the finished binary. Each concurrent builder exports its own
# private tree and publishes atomically, never a partially linked executable.
ori_revision_binary() {
	local rev_dir="$1" commit="$2" tool="$3"
	if mkdir -m 700 "$rev_dir" 2>/dev/null; then
		printf 'ori-disposable-v1\n' > "$rev_dir/.ori-expire-v1"
	fi
	[[ -d "$rev_dir" && ! -L "$rev_dir" && -f "$rev_dir/.ori-expire-v1" && ! -L "$rev_dir/.ori-expire-v1" ]] || return 1
	exec 8< "$rev_dir/.ori-expire-v1" || return 1
	python3 -B "$tool" hold "$rev_dir" <&8 || return 1
	if [[ -e "$rev_dir/ori-agent" || -L "$rev_dir/ori-agent" ]]; then
		[[ -f "$rev_dir/ori-agent" && ! -L "$rev_dir/ori-agent" && -x "$rev_dir/ori-agent" ]] || return 1
		return 0
	fi
	(
		set -e
		local staging
		staging="$(mktemp -d "$rev_dir/src.XXXXXX")"
		trap 'rm -rf -- "$staging"' EXIT
		git archive "$commit" | tar -x -C "$staging"
		cd "$staging"
		python3 -B "$tool" run go build -trimpath -o "$staging/ori-agent" ./cmd/server
		mv "$staging/ori-agent" "$rev_dir/ori-agent"
	)
}
