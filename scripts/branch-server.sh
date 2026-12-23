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
#   ORI_BRANCH_START=onboarded start On Boarded instead of Empty (see "Starts")
#   ORI_BRANCH_ONBOARDING=1    keep the onboarding wizard instead of marking it done
#   ORI_BRANCH_MAC_APP=1       macOS: run the server as a small app instead of
#                              `go run` (see "Mac app mode" below)
#   PORT, NO_BROWSER, ...      reach the server unchanged
#
# Starts (ORI_BRANCH_START):
#   empty (default)  onboarding behind you and nothing else: no assistant, no
#                    Default model, no HQ.
#   onboarded        Empty, then, once the server this script started answers,
#                    the branch's own API hires the personal assistant on your
#                    Default model and builds the HQ, with no stations. Nothing
#                    is written to the server's files, and no model is called.
#   - The Default model is the provider and model name your real Ori uses
#     (~/Library/Application Support/OriAgent/settings.json). Only those two
#     names are read from that file, never a key. Keys reach the branch server
#     through the checkout's .env, as for Empty.
#   - The assistant takes the name onboarding copies (assistant_name), else
#     "Assistant". The HQ is "My HQ" in this Mac's time zone, with its daily
#     brief schedule off: a scheduled brief catches up a missed slot within
#     minutes, which would be a model turn nobody asked for. Opening Home still
#     asks for today's brief, and the HQ's first open starts its goal run, as
#     in your real Ori: those are model turns on the Default model.
#   - The requests come from the checkout's own copy of this script when it has
#     them (they travel with the routes they call), else from this copy.
#   - The server opens no browser tab by itself; the browser opens once the
#     state is in place (NO_BROWSER and --no-browser still keep it closed).
#   - The server listens where the replay looks: PORT, else --port, else 8765,
#     passed to it as PORT (which beats the checkout's .env).
#   - A step that fails is named in one line with what is and is not in place.
#     The server keeps running; nothing is wiped again or retried.
#   - Refused before anything is emptied: together with ORI_BRANCH_ONBOARDING=1,
#     a go command other than running the server, no Default model to use.
#
# Mac app mode (ORI_BRANCH_MAC_APP=1 go run ./cmd/server):
#   macOS asks the person only on behalf of an app. A server started from a
#   terminal is the terminal's, so it never gets the calendar dialog, and a
#   `go run` build has no calendar helper beside it. This mode builds the
#   checkout into build/branch-app/OriAgent Branch.app (scripts/mac-app-bundle.sh:
#   server, calendar helper, the calendar sentences in Info.plist, bundle id
#   com.ori.ori-agent.branch; the contacts helper is in it too, but a branch
#   server never starts that one) and opens it through macOS with the same throwaway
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
ORI_BRANCH_START=onboarded starts On Boarded: the assistant hired on your
Default model and the HQ built, through the branch's own API.
On macOS, ORI_BRANCH_MAC_APP=1 runs the server as a small app so macOS asks
for calendar access in its name; see the comment at the top of this script.
USAGE
}

say() {
	printf 'branch-server: %s\n' "$1" >&2
}

real_data="$HOME/Library/Application Support/OriAgent"

# real_app_state prints one top-level string from the real Ori's app_state.json,
# or nothing.
real_app_state() { # key
	[[ -r "$real_data/app_state.json" ]] || return 0
	jq -r --arg key "$1" '.[$key] // empty | strings' "$real_data/app_state.json" 2>/dev/null || true
}

# --- starts -----------------------------------------------------------------

onboarded_provider=""
onboarded_model=""
onboarded_name=""
onboarded_browser=""
replay_script=""

start_onboarded() {
	[[ "${ORI_BRANCH_START:-empty}" == "onboarded" ]]
}

# server_run_target: `go run` with the server package among its arguments.
server_run_target() { # go args...
	local arg
	[[ "${1:-}" == "run" ]] || return 1
	for arg in "${@:2}"; do
		case "$arg" in
		./cmd/server | ./cmd/server/ | cmd/server | cmd/server/ | ./cmd/server/main.go) return 0 ;;
		esac
	done
	return 1
}

# check_start takes the checkout and the go arguments and, before anything is
# emptied, refuses a start it cannot make. For On Boarded it settles everything
# the replay needs that is known before the server runs.
check_start() { # top, go args...
	local top="$1" tool arg
	shift
	case "${ORI_BRANCH_START:-empty}" in
	empty) return 0 ;;
	onboarded) ;;
	*) die "ORI_BRANCH_START is empty or onboarded, not \"${ORI_BRANCH_START}\"" ;;
	esac
	[[ "${ORI_BRANCH_ONBOARDING:-0}" != "1" ]] ||
		die "ORI_BRANCH_START=onboarded puts onboarding behind you, so it cannot keep the wizard too; unset ORI_BRANCH_ONBOARDING or ORI_BRANCH_START"
	server_run_target "$@" || die "ORI_BRANCH_START=onboarded starts the server; it cannot run \`go $*\`"
	for tool in curl lsof ps; do
		command -v "$tool" >/dev/null 2>&1 || die "ORI_BRANCH_START=onboarded needs $tool"
	done

	# The Default model: the two names only. settings.json also holds API keys,
	# which are never read out of it.
	if [[ -r "$real_data/settings.json" ]]; then
		onboarded_provider="$(jq -r '.system_provider // empty | strings' "$real_data/settings.json" 2>/dev/null || true)"
		onboarded_model="$(jq -r '.system_model // empty | strings' "$real_data/settings.json" 2>/dev/null || true)"
	fi
	[[ -n "$onboarded_provider" && -n "$onboarded_model" ]] ||
		die "ORI_BRANCH_START=onboarded hires the assistant on your Default model, and macOS Ori's $real_data/settings.json names none; choose one in Ori's Settings, or start Empty"
	onboarded_name="$(real_app_state assistant_name)"
	[[ -n "$onboarded_name" ]] || onboarded_name="Assistant"

	# The browser opens after the replay, unless the person kept it closed.
	# Go's flag package spells a true boolean several ways.
	onboarded_browser=1
	[[ -z "${NO_BROWSER:-}" && "${ORI_NO_DESKTOP_OPEN:-0}" != "1" ]] || onboarded_browser=0
	onboarded_port=""
	local next_is_port=0
	local no_browser_flag='^--?no-browser(=(1|t|T|true|TRUE|True))?$'
	local port_value_flag='^--?port=(.*)$' port_flag='^--?port$'
	for arg in "$@"; do
		if [[ "$next_is_port" == 1 ]]; then
			onboarded_port="$arg"
			next_is_port=0
		elif [[ "$arg" =~ $no_browser_flag ]]; then
			onboarded_browser=0
		elif [[ "$arg" =~ $port_value_flag ]]; then
			onboarded_port="${BASH_REMATCH[1]}"
		elif [[ "$arg" =~ $port_flag ]]; then
			next_is_port=1
		fi
	done
	[[ -z "$onboarded_port" || "$onboarded_port" =~ ^[0-9]+$ ]] || die "ORI_BRANCH_START=onboarded: --port must be a number, not \"$onboarded_port\""

	# The checkout's own requests when it speaks the same replay contract, so
	# they match its routes. A changed contract is a new version, never a
	# silent mismatch between the two copies.
	if [[ -f "$top/scripts/branch-server.sh" ]] && grep -q '^on_boarded_replay_v1() {' "$top/scripts/branch-server.sh"; then
		replay_script="$top/scripts/branch-server.sh"
	else
		replay_script="$script_dir/branch-server.sh"
	fi
}

onboarded_port=""
replay_cmd=()

# set_replay_cmd fills replay_cmd with the On Boarded replay for one server.
# Its arguments are contract v1; see on_boarded_replay_v1.
set_replay_cmd() { # server-pid, port, app executable or "", app PIDs to skip
	replay_cmd=(bash "$replay_script" on-boarded-replay-v1 "$1" "$2" "$root"
		"$onboarded_provider" "$onboarded_model" "$onboarded_name" "$onboarded_browser" "$3" "$4")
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
	printf 'branch-server: Mac app mode: building %s (server + helpers)\n' "${app#"$top"/}" >&2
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
		--env "ORI_DOTENV_DIR=$top")
	if start_onboarded; then
		# The replay opens the browser once the state is in place.
		open_args+=(--env "NO_BROWSER=1")
	fi
	open_args+=("$app")
	if [[ ${#server_args[@]} -gt 0 ]]; then
		open_args+=(--args "${server_args[@]}")
	fi

	# An instance of this app that is already running (another terminal, or
	# one still stopping) has the same executable: the replay must skip it.
	local earlier_apps=""
	if start_onboarded; then
		earlier_apps="$(mac_app_pids | tr '\n' ' ')"
	fi

	trap 'stop_replay; stop_mac_app; exit 130' INT
	trap 'stop_replay; stop_mac_app; exit 143' TERM
	trap 'stop_replay; stop_mac_app; exit 129' HUP
	printf 'branch-server: opening %s; macOS asks for calendar access in its name. Ctrl-C stops it.\n' "$mac_app_name" >&2
	open "${open_args[@]}" &
	open_pid=$!
	if start_onboarded; then
		# A child of this script, which stops it with the app; the listener it
		# talks to must be this app's executable, started by this open.
		set_replay_cmd "$$" "$port" "$mac_app_exe" "$earlier_apps"
		"${replay_cmd[@]}" </dev/null &
		replay_pid=$!
	fi
	wait "$open_pid" || status=$?
	stop_replay
	trap - INT TERM HUP
	return "$status"
}

# mac_app_pids prints the PIDs running this checkout's app executable.
mac_app_pids() {
	local pid cmd
	[[ -n "$mac_app_exe" ]] || return 0
	while read -r pid cmd; do
		if [[ "$cmd" == "$mac_app_exe" || "$cmd" == "$mac_app_exe "* ]]; then
			printf '%s\n' "$pid"
		fi
	done < <(ps -A -o pid= -o args=)
}

replay_pid=""

# stop_replay stops the Mac app mode replay while it is still this script's
# running job; a finished one's PID may belong to another process by now.
stop_replay() {
	[[ -n "$replay_pid" ]] || return 0
	if jobs -pr | grep -qx "$replay_pid"; then
		kill "$replay_pid" 2>/dev/null || true
	fi
	replay_pid=""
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
	local user_name="" assistant_name=""
	mkdir -p "$data"
	jq -n --arg root "$root" \
		'{workspace_root: $root, workspace_root_confirmed: true}' >"$data/settings.json"
	[[ "${ORI_BRANCH_ONBOARDING:-0}" != "1" ]] || return 0
	user_name="$(real_app_state user_name)"
	assistant_name="$(real_app_state assistant_name)"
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
	check_start "$top" "$@"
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
	if start_onboarded; then
		# The server listens where the replay looks: PORT, else --port, else
		# 8765, passed as PORT, which beats both the flag and the checkout's .env.
		[[ -n "${PORT:-}" || -z "$onboarded_port" ]] || port="$onboarded_port"
		# exec keeps this PID, so the replay waits for a listener whose parent is
		# `go run`. The subshell exits at once and leaves the replay to init, so
		# the server never holds an unreaped child.
		set_replay_cmd "$$" "$port" "" ""
		("${replay_cmd[@]}" </dev/null &)
		exec env ORI_DATA_DIR="$root/.ori-data" NO_BROWSER=1 PORT="$port" go "$@"
	fi
	exec env ORI_DATA_DIR="$root/.ori-data" go "$@"
}

# --- On Boarded replay ------------------------------------------------------
#
# on-boarded-replay-v1 is started by `start`, never by a person. It talks only
# to the server that start launched: it waits until the port's listener is that
# process (go run's child, or the Mac app's executable from start's own open)
# and answers for the throwaway root, checks the listener again before each
# write, and gives up when that process is gone. Every piece of state comes
# from the server's own routes, as Home's hire preset and the guided Map
# walkthrough send them. curl ignores ~/.curlrc and proxy settings.

replay_base=""
api_status=""
api_body=""

# api sends one request to the replay's server; api_status and api_body hold
# the answer. Succeeds on a 2xx.
api() { # method, path, [json body]
	local out
	# -q (first) skips ~/.curlrc and --noproxy keeps proxy settings from
	# carrying a request anywhere but this server.
	local -a args=(-q --noproxy '*' -sS --max-time 60 -X "$1" -H 'Accept: application/json' -w '\n%{http_code}')
	[[ -z "${3:-}" ]] || args+=(-H 'Content-Type: application/json' --data-binary "$3")
	out="$(curl "${args[@]}" "$replay_base$2" 2>/dev/null)" || true
	api_status="${out##*$'\n'}"
	api_body="${out%$'\n'*}"
	[[ "$api_status" =~ ^2[0-9][0-9]$ ]]
}

# api_error is the server's own sentence for a failed request, or its status.
api_error() {
	local message=""
	message="$(jq -r '.error // .message // empty | strings' <<<"$api_body" 2>/dev/null || true)"
	if [[ -n "$message" ]]; then
		printf '%s' "${message%.}"
	elif [[ "$api_status" =~ ^[1-9][0-9][0-9]$ ]]; then
		printf 'HTTP %s' "$api_status"
	else
		printf 'the server did not answer'
	fi
}

replay_port=""
replay_server_pid=""
replay_app_exe=""
replay_skip_pids=""

# own_listener: the port's listener is the process start launched: go run's
# child, or the app executable started by start's own open (an instance that
# was already running is skipped).
own_listener() {
	local pid parent cmd
	for pid in $(lsof -nP -iTCP:"$replay_port" -sTCP:LISTEN -t 2>/dev/null); do
		if [[ -n "$replay_app_exe" ]]; then
			case " $replay_skip_pids " in *" $pid "*) continue ;; esac
			cmd="$(ps -o args= -p "$pid" 2>/dev/null || true)"
			[[ "$cmd" != "$replay_app_exe" && "$cmd" != "$replay_app_exe "* ]] || return 0
		else
			[[ "$pid" != "$replay_server_pid" ]] || return 0
			parent="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
			[[ "$parent" != "$replay_server_pid" ]] || return 0
		fi
	done
	return 1
}

# server_root is the workspace directory the replay's server answers for.
server_root() {
	api GET /api/settings/workspace-root || return 1
	jq -r '.effective_workspace_root // empty | strings' <<<"$api_body" 2>/dev/null || true
}

# wait_for_own_server returns once the listener is start's own server and it
# answers for the throwaway root; otherwise it says why and fails.
wait_for_own_server() {
	local answer deadline=$((SECONDS + 900))
	while :; do
		if replay_server_gone; then
			say "On Boarded not started: the server stopped before it answered on port $replay_port. Nothing was hired."
			return 1
		fi
		if own_listener && answer="$(server_root)"; then
			[[ "$answer" != "$root" ]] || return 0
			say "On Boarded not started: the server on port $replay_port answers for ${answer:-no workspace directory}, not $root. Nothing was hired."
			return 1
		fi
		if ((SECONDS >= deadline)); then
			say "On Boarded not started: the server did not answer on port $replay_port in 15 minutes. Nothing was hired."
			return 1
		fi
		sleep 0.5
	done
}

# replay_state describes what the server holds now, in two lists.
replay_state() {
	local done="" missing="" state="" name="" model=""
	if api GET /api/onboarding/status && [[ "$(jq -r '.completed // .status.completed // false' <<<"$api_body" 2>/dev/null)" == "true" ]]; then
		done="onboarding"
	else
		missing="onboarding"
	fi
	if api GET /api/settings/system-model && [[ "$(jq -r '.configured // false' <<<"$api_body" 2>/dev/null)" == "true" ]]; then
		model="$(jq -r '"\(.provider)/\(.model)"' <<<"$api_body")"
		done="${done:+$done, }Default model $model"
	else
		missing="${missing:+$missing, }the Default model"
	fi
	if api GET /api/personal-assistant; then
		state="$(jq -r '.personal_assistant.state // empty' <<<"$api_body" 2>/dev/null || true)"
		name="$(jq -r '.personal_assistant.display_name // empty' <<<"$api_body" 2>/dev/null || true)"
	fi
	case "$state" in
	needs_hire) missing="${missing:+$missing, }the assistant, the HQ" ;;
	hiring)
		done="${done:+$done, }part of the hire of ${name:-the assistant}"
		missing="${missing:+$missing, }a finished hire, the HQ"
		;;
	needs_hq)
		done="${done:+$done, }${name:-the assistant} hired"
		missing="${missing:+$missing, }the HQ"
		;;
	provisioning_hq)
		done="${done:+$done, }${name:-the assistant} hired, part of the HQ"
		missing="${missing:+$missing, }a finished HQ"
		;;
	active | paused) done="${done:+$done, }${name:-the assistant} hired, the HQ" ;;
	repair_needed) missing="${missing:+$missing, }records that agree (${name:-the assistant} needs repair)" ;;
	*) missing="${missing:+$missing, }an answer about the assistant" ;;
	esac
	printf 'In place: %s. Not in place: %s.' "${done:-nothing}" "${missing:-nothing}"
}

# replay_server_gone: the server start launched has stopped (Ctrl-C), so its
# answers say nothing about what it saved. Unknown (the test) is not gone.
replay_server_gone() {
	[[ -n "$replay_server_pid" ]] && ! kill -0 "$replay_server_pid" 2>/dev/null
}

# replay_still_own checks again, before each write, that the port's listener
# is still start's own server.
replay_still_own() {
	[[ -n "$replay_server_pid" ]] || return 0
	! replay_server_gone && own_listener
}

# replay_stopped names the failed step and what the server holds. The state is
# read first: a server gone by then has said nothing true about it.
replay_stopped() { # step, [reason]
	local reason state
	reason="${2:-$(api_error)}"
	state="$(replay_state)"
	if replay_server_gone; then
		say "On Boarded stopped at $1: the server stopped."
		return
	fi
	say "On Boarded stopped at $1: $reason. $state The server keeps running."
}

# replay_timezone is this Mac's zone name, as the walkthrough takes it from the
# browser; empty lets the server use UTC.
replay_timezone() {
	local zone
	zone="$(readlink /etc/localtime 2>/dev/null || true)"
	[[ "$zone" == */zoneinfo/* ]] || return 0
	printf '%s' "${zone##*/zoneinfo/}"
}

replay_steps() { # provider, model, assistant name
	local state version body
	if ! api GET /api/personal-assistant; then
		replay_stopped "reading the assistant"
		return 1
	fi
	state="$(jq -r '.personal_assistant.state // empty' <<<"$api_body")"
	version="$(jq -r '.personal_assistant.state_version // 0' <<<"$api_body")"
	if [[ "$state" != "needs_hire" ]]; then
		replay_stopped "hiring the assistant" "the assistant is ${state:-unknown}, not waiting to be hired"
		return 1
	fi

	# Home's hire preset: the server saves the Default model, then hires.
	if ! replay_still_own; then
		replay_stopped "hiring the assistant" "the server on port $replay_port is no longer the one this start launched"
		return 1
	fi
	body="$(jq -n --arg provider "$1" --arg model "$2" --arg name "$3" --argjson version "$version" '{
		request_id: "branch-onboarded-hire", if_version: $version,
		display_name: $name, appearance: {mode: "generated", generated: {}},
		mandate: "", focus_areas: ["plan_my_day"],
		model: {provider: $provider, model: $model, reasoning_effort: ""}}')"
	if ! api POST /api/personal-assistant/hire "$body"; then
		replay_stopped "hiring the assistant"
		return 1
	fi
	version="$(jq -r '.personal_assistant.state_version // 0' <<<"$api_body")"

	# The guided Map walkthrough's build, with no notes and no stations.
	if ! replay_still_own; then
		replay_stopped "building the HQ" "the server on port $replay_port is no longer the one this start launched"
		return 1
	fi
	body="$(jq -n --arg timezone "$(replay_timezone)" --argjson version "$version" '{
		request_id: "branch-onboarded-hq", if_version: $version,
		name: "My HQ", timezone: $timezone, scope: "all",
		include_future_workspaces: true, schedule_enabled: false,
		notes: {include: false}}')"
	if ! api POST /api/personal-assistant/hq "$body"; then
		replay_stopped "building the HQ"
		return 1
	fi
	return 0
}

replay_open_browser() {
	local url="http://localhost:$replay_port"
	if command -v open >/dev/null 2>&1 && [[ "$(uname -s)" == "Darwin" ]]; then
		open "$url" >/dev/null 2>&1 || true
	elif command -v xdg-open >/dev/null 2>&1; then
		xdg-open "$url" >/dev/null 2>&1 || true
	fi
}

# on_boarded_replay_v1 is replay contract v1, the arguments set_replay_cmd
# sends. A copy of this script runs another copy's replay only when both speak
# the same version, so changing these arguments means a new version.
on_boarded_replay_v1() { # server-pid port root provider model name browser app-exe skip-pids
	[[ $# -eq 9 ]] || die "on-boarded-replay-v1 is started by \`start\`"
	local provider="$4" model="$5" name="$6" browser="$7" state
	replay_server_pid="$1"
	replay_port="$2"
	root="$3"
	replay_app_exe="$8"
	replay_skip_pids="$9"
	[[ "$root" == /* && -d "$root" && "$root" == "$(cd "$root" && pwd -P)" ]] || die "on-boarded-replay-v1 needs the canonical throwaway root, not $root"
	reject_unsafe "$root"
	[[ -f "$root/.ori-data/settings.json" ]] || die "on-boarded-replay-v1: $root was not seeded by start"
	replay_base="http://127.0.0.1:$replay_port"

	say "On Boarded: once the server answers on port $replay_port, its own API hires $name on $provider/$model and builds the HQ"
	wait_for_own_server || return 0
	if replay_steps "$provider" "$model" "$name"; then
		state="$(replay_state)"
		if replay_server_gone; then
			say "On Boarded: the server stopped before what is in place could be read back."
			return 0
		fi
		say "On Boarded: $state"
	fi
	[[ "$browser" != 1 ]] || replay_server_gone || replay_open_browser
}

# Sourced (internal/server's On Boarded test), it only defines the functions.
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

case "${1:-}" in
applies) applies ;;
start)
	shift
	start "$@"
	;;
on-boarded-replay-v1)
	shift
	on_boarded_replay_v1 "$@"
	;;
-h | --help | help | "") usage ;;
*) die "unknown command: $1 (applies | start)" ;;
esac
