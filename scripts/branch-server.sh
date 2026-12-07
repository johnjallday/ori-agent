#!/usr/bin/env bash
#
# branch-server.sh — run Ori from a branch checkout against a throwaway
# workspace directory that is EMPTIED on every start.
#
# branch-server.zsh (source it from ~/.zshrc) routes a plain `go run ./cmd/server`
# here whenever the current directory is an Ori checkout other than the shared
# dev worktree (ori-agent-dev) or a checkout on the dev or main branch. Those
# keep running the server exactly as typed, against their own data.
#
# Usage:
#   branch-server.sh applies
#       Exit 0 when the current directory should use the throwaway directory,
#       1 otherwise. Prints nothing.
#   branch-server.sh start [go args...]
#       Empty the throwaway directory, seed it, and exec `go <args>` with
#       ORI_DATA_DIR pointing inside it. Without args: `go run ./cmd/server`.
#
# Environment:
#   ORI_BRANCH_WORKSPACE_ROOT  throwaway directory; falls back to
#                              WT_TEST_WORKSPACE_DIR (the folder `wt new test`
#                              resets), then $HOME/Test
#   ORI_BRANCH_ONBOARDING=1    keep the onboarding wizard instead of marking it done
#   ORI_BRANCH_MAC_APP=1       macOS: run the server as a small app instead of
#                              `go run` (see "Mac app mode" below)
#   PORT, NO_BROWSER, ...      reach the server unchanged
#
# Mac app mode (ORI_BRANCH_MAC_APP=1 go run ./cmd/server):
#   macOS asks the person only on behalf of an app. A server started from a
#   terminal is the terminal's, so it never gets the calendar dialog, and a
#   `go run` build has no calendar helper beside it. This mode builds the
#   checkout into build/branch-app/OriAgent Branch.app (scripts/mac-app-bundle.sh:
#   server, calendar helper, the calendar sentences in Info.plist, bundle id
#   com.ori.ori-agent.branch) and opens it through macOS with the same throwaway
#   directory and port. Its output goes to this terminal; Ctrl-C stops it.
#   - `open` hands the app this shell's environment, PATH included (measured on
#     macOS 26.3); --env adds the data dir, the port and ORI_DOTENV_DIR, because
#     an app starts in / and would otherwise miss the checkout's .env.
#   - Server flags after the package reach the app (`go run ./cmd/server
#     --verbose`); go flags before it (-race) cannot, and are refused.
#   - A checkout from before this mode has no scripts/mac-app-bundle.sh, so the
#     copy beside this script builds it (the zsh wrapper runs ori-agent-dev's
#     copy). Its server predates ORI_DOTENV_DIR and does not read the
#     checkout's .env; exported variables still reach it.
#   - Signed ad hoc, every start is a new app to macOS, which asks for calendar
#     access again. With ORI_MACOS_SIGNING_IDENTITY set (docs/MACOS_SIGNING.md)
#     the permission survives rebuilds. To forget it:
#     tccutil reset Calendar com.ori.ori-agent.branch
#
# Layout after a start:
#   <root>/            workspace directory (settings.json workspace_root)
#   <root>/.ori-data/  data dir (ORI_DATA_DIR): settings.json, app_state.json,
#                      sessions.db, vaults, agent_state. Hidden, so folder scans
#                      of the workspace directory skip it.
#
# The directory is wiped without confirmation: never point it at real data, and
# never hand it to a demo or smoke sandbox (see "Smoke Testing" in CLAUDE.md).
set -euo pipefail

ORI_MODULE="github.com/johnjallday/ori-agent"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
root="${ORI_BRANCH_WORKSPACE_ROOT:-${WT_TEST_WORKSPACE_DIR:-$HOME/Test}}"

die() {
	printf 'branch-server: %s\n' "$1" >&2
	exit 2
}

usage() {
	cat <<'USAGE'
usage: branch-server.sh applies
       branch-server.sh start [go args...]   (default: run ./cmd/server)

Runs Ori against a throwaway workspace directory (ORI_BRANCH_WORKSPACE_ROOT,
else WT_TEST_WORKSPACE_DIR, else $HOME/Test) that is emptied before every
start. Set ORI_BRANCH_ONBOARDING=1 to keep the onboarding wizard.
On macOS, ORI_BRANCH_MAC_APP=1 runs the server as a small app so macOS asks
for calendar access in its name; see the comment at the top of this script.
USAGE
}

mac_app_name="OriAgent Branch"
mac_app_bundle_id="com.ori.ori-agent.branch"
mac_app_exe=""
mac_app_bundler=""
server_args=()

mac_app_mode() {
	[[ "${ORI_BRANCH_MAC_APP:-0}" == "1" ]]
}

# check_mac_app takes the checkout and the go arguments and, before anything is
# emptied, either keeps the server's own flags in server_args or refuses: the
# app is built by scripts/mac-app-bundle.sh, so nothing but server flags can
# reach it. The checkout's own builder is used; a checkout from before Mac app
# mode uses the one beside this script (the wrapper runs ori-agent-dev's copy).
check_mac_app() { # top, go args...
	local top="$1"
	shift
	[[ "$(uname -s)" == "Darwin" ]] || die "ORI_BRANCH_MAC_APP=1 needs macOS"
	if [[ -x "$top/scripts/mac-app-bundle.sh" ]]; then
		mac_app_bundler="$top/scripts/mac-app-bundle.sh"
	elif [[ -x "$script_dir/mac-app-bundle.sh" ]]; then
		mac_app_bundler="$script_dir/mac-app-bundle.sh"
	else
		die "ORI_BRANCH_MAC_APP=1 needs scripts/mac-app-bundle.sh, in this checkout or beside $script_dir/branch-server.sh"
	fi
	[[ "${1:-}" == "run" ]] || die "ORI_BRANCH_MAC_APP=1 runs the server; it cannot run \`go $*\`"
	case "${2:-}" in
	./cmd/server | ./cmd/server/ | cmd/server | cmd/server/ | ./cmd/server/main.go) ;;
	*) die "ORI_BRANCH_MAC_APP=1 builds the app itself, so go flags cannot reach it: \`go $*\` (server flags go after ./cmd/server)" ;;
	esac
	server_args=("${@:3}")
}

# stop_mac_app stops this checkout's app, found by its executable path. An
# app opened through macOS is not a child of this script, so Ctrl-C does not
# reach it by itself.
stop_mac_app() {
	local pid cmd alive pids=()
	[[ -n "$mac_app_exe" ]] || return 0
	while read -r pid cmd; do
		if [[ "$cmd" == "$mac_app_exe" || "$cmd" == "$mac_app_exe "* ]]; then
			pids+=("$pid")
		fi
	done < <(ps -A -o pid= -o args=)
	[[ ${#pids[@]} -gt 0 ]] || return 0
	printf 'branch-server: stopping %s (PID %s)\n' "$mac_app_name" "${pids[*]}" >&2
	kill "${pids[@]}" 2>/dev/null || true
	# Graceful shutdown can take a while; until it is done the process still
	# owns the data dir's installation lock.
	for _ in $(seq 1 60); do
		alive=0
		for pid in "${pids[@]}"; do
			if kill -0 "$pid" 2>/dev/null; then
				alive=1
			fi
		done
		[[ "$alive" == 1 ]] || return 0
		sleep 0.5
	done
	printf 'branch-server: %s is still stopping (PID %s)\n' "$mac_app_name" "${pids[*]}" >&2
}

# run_mac_app builds the checkout into an app and opens it through macOS with
# the throwaway data dir and port, then waits until it exits or Ctrl-C.
run_mac_app() { # top, port
	local top="$1" port="$2" app data tty_name out err open_pid status=0
	local -a open_args
	app="$top/build/branch-app/$mac_app_name.app"
	data="$root/.ori-data"
	printf 'branch-server: Mac app mode: building %s (server + calendar helper)\n' "${app#"$top"/}" >&2
	"$mac_app_bundler" "$app" "$mac_app_bundle_id" "$mac_app_name"
	mac_app_exe="$app/Contents/MacOS/ori-agent"

	# Output: this terminal when there is one, otherwise two log files.
	tty_name=""
	if [[ -t 1 ]]; then
		tty_name="$(ps -o tty= -p $$ 2>/dev/null | tr -d ' ')"
	fi
	if [[ -n "$tty_name" && "$tty_name" != "??" && -w "/dev/$tty_name" ]]; then
		out="/dev/$tty_name"
		err="/dev/$tty_name"
	else
		out="$data/server.out.log"
		err="$data/server.err.log"
		printf 'branch-server: output in %s and %s\n' "$out" "$err" >&2
	fi

	# `open` passes this shell's environment on; these are what differ from it.
	open_args=(-n -W
		--stdout "$out" --stderr "$err"
		--env "ORI_DATA_DIR=$data"
		--env "PORT=$port"
		--env "ORI_DOTENV_DIR=$top"
		"$app")
	if [[ ${#server_args[@]} -gt 0 ]]; then
		open_args+=(--args "${server_args[@]}")
	fi

	trap 'stop_mac_app; exit 130' INT
	trap 'stop_mac_app; exit 143' TERM
	trap 'stop_mac_app; exit 129' HUP
	printf 'branch-server: opening %s; macOS asks for calendar access in its name. Ctrl-C stops it.\n' "$mac_app_name" >&2
	open "${open_args[@]}" &
	open_pid=$!
	wait "$open_pid" || status=$?
	trap - INT TERM HUP
	return "$status"
}

# checkout_root prints the top level of the Ori checkout containing the current
# directory, or fails quietly when the directory is not inside one.
checkout_root() {
	local top
	top="$(git rev-parse --show-toplevel 2>/dev/null)" || return 1
	[[ -f "$top/go.mod" ]] || return 1
	grep -q "^module $ORI_MODULE\$" "$top/go.mod" || return 1
	printf '%s\n' "$top"
}

# applies: not the shared dev worktree, and not a checkout on dev or main.
applies() {
	local top branch
	top="$(checkout_root)" || return 1
	[[ "$(basename "$top")" != "ori-agent-dev" ]] || return 1
	branch="$(git -C "$top" branch --show-current 2>/dev/null || true)"
	case "$branch" in
	dev | main) return 1 ;;
	esac
	return 0
}

# reject_unsafe dies when a path is clearly not a throwaway folder: anything
# outside $HOME or $TMPDIR, and the home folders people keep real work in.
reject_unsafe() {
	local path="$1" tmp base
	tmp="${TMPDIR:-/tmp}"
	tmp="${tmp%/}"
	# Both spellings of each base: as given, and with symlinks resolved (on
	# macOS $TMPDIR lives behind /var -> /private/var).
	for base in "$HOME" "$(cd "$HOME" && pwd -P)"; do
		case "$path" in
		"$base" | "$base/Ori Workspaces" | "$base/Ori Workspaces/"* | "$base/Library" | "$base/Library/"* | "$base/Projects" | "$base/Projects/"* | "$base/Desktop" | "$base/Documents" | "$base/Downloads")
			die "refusing to wipe $path"
			;;
		esac
	done
	[[ ! -e "$path/.git" ]] || die "refusing to wipe $path: it is a git repository"
	for base in "$HOME" "$(cd "$HOME" && pwd -P)" "$tmp" "$(cd "$tmp" && pwd -P)"; do
		[[ "$path" != "$base/"* ]] || return 0
	done
	die "refusing to wipe $path: not inside \$HOME or \$TMPDIR"
}

# guard_root checks the configured directory as written, creates it if needed,
# then checks it again with symlinks resolved and leaves $root canonical.
guard_root() {
	[[ "$root" == /* ]] || die "ORI_BRANCH_WORKSPACE_ROOT must be absolute: $root"
	root="$(printf '%s' "$root" | tr -s '/')"
	root="${root%/}"
	reject_unsafe "$root"
	mkdir -p "$root"
	root="$(cd "$root" && pwd -P)"
	reject_unsafe "$root"
}

# seed writes the two files that make the server treat the throwaway directory
# as an already-confirmed workspace root with onboarding behind it.
seed() {
	local data="$root/.ori-data"
	local real_state="$HOME/Library/Application Support/OriAgent/app_state.json"
	local user_name="" assistant_name=""
	mkdir -p "$data"
	jq -n --arg root "$root" \
		'{workspace_root: $root, workspace_root_confirmed: true}' >"$data/settings.json"
	[[ "${ORI_BRANCH_ONBOARDING:-0}" != "1" ]] || return 0
	if [[ -r "$real_state" ]]; then
		user_name="$(jq -r '.user_name // empty' "$real_state" 2>/dev/null || true)"
		assistant_name="$(jq -r '.assistant_name // empty' "$real_state" 2>/dev/null || true)"
	fi
	jq -n --arg now "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
		--arg user "$user_name" --arg assistant "$assistant_name" \
		'{onboarding: {completed: true, completed_at: $now, current_step: 3,
		               steps_completed: ["step-welcome", "step-model", "step-done"]}}
		 + (if $user == "" then {} else {user_name: $user} end)
		 + (if $assistant == "" then {} else {assistant_name: $assistant} end)' \
		>"$data/app_state.json"
}

start() {
	local top branch port
	command -v jq >/dev/null 2>&1 || die "jq is required (brew install jq)"
	top="$(checkout_root)" || die "run this from inside an Ori checkout (module $ORI_MODULE)"
	[[ $# -gt 0 ]] || set -- run ./cmd/server
	if mac_app_mode; then
		check_mac_app "$top" "$@"
	fi
	guard_root
	branch="$(git -C "$top" branch --show-current 2>/dev/null || true)"
	[[ -n "$branch" ]] || branch="$(git -C "$top" rev-parse --short HEAD 2>/dev/null || echo detached)"

	# Wipe every entry, hidden ones included. The directory itself stays, so an
	# open Finder window and the configured path remain valid.
	find "$root" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
	seed

	port="${PORT:-8765}"
	if lsof -iTCP:"$port" -sTCP:LISTEN -P -n >/dev/null 2>&1; then
		printf 'branch-server: port %s already has a listener; Ori stops an existing ori-agent on its port\n' "$port" >&2
	fi
	printf 'branch-server: %s @ %s\n' "$branch" "$top" >&2
	printf 'branch-server: workspace directory %s (emptied)\n' "$root" >&2
	printf 'branch-server: data dir %s/.ori-data\n' "$root" >&2
	if mac_app_mode; then
		run_mac_app "$top" "$port"
		return
	fi
	exec env ORI_DATA_DIR="$root/.ori-data" go "$@"
}

case "${1:-}" in
applies) applies ;;
start)
	shift
	start "$@"
	;;
-h | --help | help | "") usage ;;
*) die "unknown command: $1 (applies | start)" ;;
esac
