#!/usr/bin/env bash
#
# e2e-fresh.sh — run Playwright specs, each against its own freshly started,
# isolated demo server.
#
# Usage:
#   ./scripts/e2e-fresh.sh [--port PORT] [--tail N] [--rev REV] [--sandbox DIR] [--env KEY=VAL] spec [spec ...] [-- playwright args]
#
# --rev REV serves a build of another commit (for example origin/dev) instead
# of the working tree, so the same specs give the baseline to compare with.
#
# --env KEY=VAL sets a variable for the Playwright run of every spec, for specs
# that read one (FAKE_CALENDAR_MCP_BIN, …). Repeatable. It is passed on to
# scripts/e2e.sh, so the command needs no `KEY=VAL` shell prefix.
#
# --sandbox DIR explicitly reuses one owned ori-e2e.* sandbox for one spec.
# The server is still freshly built/started/stopped, so several invocations
# exercise real restarts without editing stored application state. It refuses
# unmarked, foreign-worktree or non-temporary directories.
#
# --sandbox-env NAME hands each spec its own sandbox path as NAME, for specs
# that seed folders into the sandbox (ORI_SONG_FACTS_SANDBOX,
# ORI_RECENT_SONGS_SANDBOX, …). An exported CODEX_HOME reaches the server, so
# the Codex provider works there as in `wt demo`.
#
# Many specs change durable state a later spec would trip over (a hire cannot
# be undone, onboarding is completed once), so comparing a branch with its
# baseline means one clean sandbox per spec. By hand that is start a server in
# the background, wait, run, stop it, repeat. This does it in one command:
#
#   1. builds the working tree once (bin/ori-agent),
#   2. for each spec: a new sandbox under $TMPDIR (HOME and ORI_DATA_DIR both
#      redirected, started from inside it, exactly as scripts/demo-server.sh
#      does), then ./scripts/e2e.sh against it, then the server is stopped by
#      its PID,
#   3. prints one PASS/FAIL line per spec with Playwright's own summary.
#
# The port must be free: nothing already listening is ever stopped. Sandboxes
# remain under $TMPDIR for diagnosis. Marked folders expire after 72 idle hours.
#
# Example:
#   ./scripts/e2e-fresh.sh tests/personal-assistant-foundation.spec.ts \
#     tests/starter-missions.spec.ts -- --workers=1

set -euo pipefail
cache_tool="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/local_cache.py"
source "${cache_tool%/*}/lib/local-scratch.sh"

port=8947
tail_lines=40
rev=""
sandbox_env=""
sandbox_arg=""
extra_env=()
specs=()
pw_args=()
while [[ $# -gt 0 ]]; do
	case "$1" in
	--port)
		port="${2:-}"
		shift 2
		;;
	--env)
		[[ "${2:-}" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || {
			echo "--env expects KEY=VALUE, got '${2:-}'" >&2
			exit 2
		}
		extra_env+=(--env "$2")
		shift 2
		;;
	--sandbox)
		sandbox_arg="${2:-}"
		[[ -n "$sandbox_arg" ]] || { echo "--sandbox requires a directory" >&2; exit 2; }
		shift 2
		;;
	--sandbox-env)
		sandbox_env="${2:-}"
		shift 2
		;;
	--rev)
		rev="${2:-}"
		shift 2
		;;
	--tail)
		tail_lines="${2:-}"
		shift 2
		;;
	--)
		shift
		pw_args=("$@")
		break
		;;
	*)
		specs+=("$1")
		shift
		;;
	esac
done

[[ "$port" =~ ^[0-9]+$ ]] || {
	echo "port must be a number: $port" >&2
	exit 2
}
[[ ${#specs[@]} -gt 0 ]] || {
	echo "usage: $0 [--port PORT] [--tail N] [--rev REV] [--sandbox DIR] [--sandbox-env NAME] [--env KEY=VAL] spec [spec ...] [-- playwright args]" >&2
	exit 2
}
[[ -z "$sandbox_env" || "$sandbox_env" =~ ^[A-Z][A-Z0-9_]*$ ]] || {
	echo "--sandbox-env expects an upper-case variable name, got '$sandbox_env'" >&2
	exit 2
}

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"
repo_root="$(pwd -P)"

if lsof -nP -t -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
	echo "port $port is already in use; pick another with --port" >&2
	exit 2
fi

tmp_root="${TMPDIR:-/tmp}"
tmp_root="$(cd "${tmp_root%/}" && pwd -P)"
if [[ -n "$sandbox_arg" ]]; then
	[[ ${#specs[@]} -eq 1 && -z "$rev" ]] || {
		echo "--sandbox requires one working-tree spec, without --rev" >&2
		exit 2
	}
	sandbox_arg="$(cd "$sandbox_arg" 2>/dev/null && pwd -P)" || exit 2
	case "$sandbox_arg" in
	"$tmp_root"/ori-e2e.*) ;;
	*) echo "--sandbox must be an owned ori-e2e.* directory directly under TMPDIR" >&2; exit 2 ;;
	esac
	[[ "$(dirname "$sandbox_arg")" == "$tmp_root" && -f "$sandbox_arg/.ori-demo-owner" && ! -L "$sandbox_arg/.ori-demo-owner" ]] || {
		echo "--sandbox requires a regular ownership marker" >&2
		exit 2
	}
	owner="$(<"$sandbox_arg/.ori-demo-owner")"
	[[ "$owner" == "worktree=$repo_root" ]] || { echo "--sandbox belongs to another worktree" >&2; exit 2; }
	# Renew an enrolled folder before the build can trigger idle cleanup.
	if [[ -f "$sandbox_arg/.ori-expire-v1" ]]; then
		ori_hold_scratch "$sandbox_arg" reuse "$cache_tool"
	fi
fi
if [[ -n "$rev" ]]; then
	# The same cached build scripts/demo-server.sh --rev uses; the specs still
	# come from the working tree, so a branch's specs run against its baseline.
	sha="$(git rev-parse --verify --quiet "${rev}^{commit}" || true)"
	[[ -n "$sha" ]] || {
		echo "unknown commit: $rev" >&2
		exit 2
	}
	build_root="$tmp_root/ori-rev-v2-${sha:0:12}"
	binary="$build_root/ori-agent"
	ori_revision_binary "$build_root" "$sha" "$cache_tool"
	echo "server: rev ${sha:0:12}"
else
	python3 -B "$cache_tool" run go build -trimpath -o bin/ori-agent ./cmd/server
	binary="$repo_root/bin/ori-agent"
fi

server_pid=""
stop_server() {
	[[ -n "$server_pid" ]] || return 0
	kill "$server_pid" 2>/dev/null || true
	# Until it exits the server owns its sandbox's installation lock.
	for _ in $(seq 1 300); do
		kill -0 "$server_pid" 2>/dev/null || break
		sleep 0.1
	done
	server_pid=""
}
trap stop_server EXIT

summary=()
overall=0
for spec in "${specs[@]}"; do
	sandbox="$sandbox_arg"
	if [[ -z "$sandbox" ]]; then
		sandbox="$(mktemp -d "$tmp_root/ori-e2e.XXXXXX")"
		printf 'worktree=%s\n' "$repo_root" >"$sandbox/.ori-demo-owner"
		chmod 600 "$sandbox/.ori-demo-owner"
		ori_hold_scratch "$sandbox" new "$cache_tool"
	fi
	# An empty path would point HOME and the data dir at the working tree.
	[[ -n "$sandbox" && -d "$sandbox" ]] || {
		echo "could not create a sandbox under $tmp_root" >&2
		exit 1
	}
	echo "== $spec"
	echo "   sandbox $sandbox"
	demo_home="$sandbox"
	demo_data="$sandbox"
	if [[ "${ORI_DEMO_SPLIT_PROFILE:-0}" == 1 ]]; then
		# Match demo-server.sh: Documents cannot be inside protected Ori data.
		[[ -z "${WORKSPACE_DIR:-}" && ! -L "$sandbox/home" && ! -L "$sandbox/data" ]] || exit 2
		demo_home="$sandbox/home"
		demo_data="$sandbox/data"
		mkdir -m 700 -p "$demo_home" "$demo_data"
	fi
	(cd "$sandbox" && exec env HOME="$demo_home" XDG_CONFIG_HOME="$demo_home/.config" ORI_DATA_DIR="$demo_data" PORT="$port" NO_BROWSER=1 ORI_NO_DESKTOP_OPEN=1 "$binary") \
		>>"$sandbox/server.log" 2>&1 &
	server_pid=$!

	log="$sandbox/playwright.log"
	status=0
	env_args=(${extra_env[@]+"${extra_env[@]}"})
	[[ -z "$sandbox_env" ]] || env_args+=(--env "$sandbox_env=$sandbox")
	# The ${a[@]+...} form: bash 3.2 calls an empty array unbound under set -u.
	./scripts/e2e.sh --port "$port" --wait 180 --tail 0 ${env_args[@]+"${env_args[@]}"} "$spec" -- ${pw_args[@]+"${pw_args[@]}"} \
		>"$log" 2>&1 || status=$?
	if [[ "$tail_lines" != "0" ]]; then
		tail -n "$tail_lines" "$log"
	fi
	stop_server

	result="$(grep -E '^\s+[0-9]+ (passed|failed|flaky|skipped)' "$log" | tr -s ' ' | tr '\n' ',' | sed 's/,$//')"
	if [[ "$status" -eq 0 ]]; then
		summary+=("PASS $spec —${result}")
	else
		summary+=("FAIL $spec —${result:- exit $status} (log: $log)")
		overall=1
	fi
done

echo
printf '%s\n' "${summary[@]}"
exit "$overall"
