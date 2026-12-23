#!/usr/bin/env bash
#
# Tests scripts/branch-server.sh and the `go` wrapper in branch-server.zsh
# against throwaway Git checkouts and a stub `go`, with HOME pointed at a
# fixture so no real folder is ever read or emptied.
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
server_script="$script_dir/branch-server.sh"
wrapper="$script_dir/branch-server.zsh"
fixture_parent="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
fixture_root="$(mktemp -d "$fixture_parent/ori-branch-server.XXXXXX")"

cleanup_fixture() {
	case "$fixture_root" in
	"$fixture_parent"/ori-branch-server.*)
		rm -rf "$fixture_root"
		;;
	*)
		printf 'Refusing to remove unexpected test fixture: %s\n' "$fixture_root" >&2
		;;
	esac
}
trap cleanup_fixture EXIT

fail() {
	printf 'FAIL: %s\n' "$1" >&2
	exit 1
}

command -v jq >/dev/null 2>&1 || fail "jq is required"
command -v zsh >/dev/null 2>&1 || fail "zsh is required"

# --- fixtures ---------------------------------------------------------------

# Checkouts: the shared dev worktree, a main checkout, two feature worktrees,
# and a Go project that is not Ori. Unborn branches are enough: the script only
# asks Git for the top level and the branch name.
make_checkout() { # dir, branch, module
	mkdir -p "$1"
	git -C "$1" init -q -b "$2"
	printf 'module %s\n\ngo 1.26\n' "$3" >"$1/go.mod"
}
ori_module="github.com/johnjallday/ori-agent"
dev_wt="$fixture_root/worktrees/ori-agent-dev"
main_wt="$fixture_root/ori-agent"
feature_wt="$fixture_root/worktrees/nav-collapse"
fix_wt="$fixture_root/worktrees/fix-thing"
other_project="$fixture_root/other-go-project"
make_checkout "$dev_wt" dev "$ori_module"
make_checkout "$main_wt" main "$ori_module"
make_checkout "$feature_wt" feature/nav-collapse "$ori_module"
make_checkout "$fix_wt" fix/thing "$ori_module"
make_checkout "$other_project" feature/x example.com/other

# A stub `go` that records how it was called instead of building anything.
stub_bin="$fixture_root/bin"
report="$fixture_root/go-report"
open_report="$fixture_root/open-report"
bundle_report="$fixture_root/bundle-report"
mkdir -p "$stub_bin"
cat >"$stub_bin/go" <<'STUB'
#!/usr/bin/env bash
printf 'args=%s\nORI_DATA_DIR=%s\nNO_BROWSER=%s\nPORT=%s\n' "$*" "${ORI_DATA_DIR:-<unset>}" "${NO_BROWSER:-<unset>}" "${PORT:-<unset>}" >"$STUB_GO_REPORT"
STUB
# On Boarded's tools: no port ever has a listener here and no request is ever
# sent, so the replay can only wait for the server and see it gone.
cat >"$stub_bin/lsof" <<'STUB'
#!/usr/bin/env bash
exit 1
STUB
cat >"$stub_bin/curl" <<'STUB'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >>"$STUB_CURL_REPORT"
exit 7
STUB
chmod +x "$stub_bin/go" "$stub_bin/lsof" "$stub_bin/curl"

# A fake home with the real app's state and settings files, so name copying and
# the Default model are observable. The key must never come out of the file.
home="$fixture_root/home"
mkdir -p "$home/Library/Application Support/OriAgent" "$home/Test"
printf '{"user_name":"Casey","assistant_name":"Pixel","onboarding":{"completed":true}}\n' \
	>"$home/Library/Application Support/OriAgent/app_state.json"
real_settings="$home/Library/Application Support/OriAgent/settings.json"
printf '{"system_provider":"codex","system_model":"gpt-5.5","openai_api_key":"sk-fixture-never-printed"}\n' >"$real_settings"
default_root="$(cd "$home/Test" && pwd -P)"
curl_report="$fixture_root/curl-report"

# run_in runs a command from a directory with the fixture environment and
# returns its exit status without tripping set -e.
run_in() { # dir, command...
	local dir="$1"
	shift
	(cd "$dir" && env -u ORI_BRANCH_WORKSPACE_ROOT -u WT_TEST_WORKSPACE_DIR -u ORI_BRANCH_ONBOARDING -u ORI_BRANCH_MAC_APP -u CLAUDECODE \
		-u ORI_BRANCH_START -u NO_BROWSER -u ORI_NO_DESKTOP_OPEN -u PORT \
		HOME="$home" PATH="$stub_bin:$PATH" STUB_GO_REPORT="$report" STUB_CURL_REPORT="$curl_report" \
		STUB_OPEN_REPORT="$open_report" STUB_BUNDLE_REPORT="$bundle_report" "$@") && return 0 || return $?
}

report_value() { # key
	grep "^$1=" "$report" | cut -d= -f2-
}

stale_root() { # fill the default root with leftovers from a previous round
	mkdir -p "$home/Test/old-workspace/sub" "$home/Test/.ori-data"
	printf 'stale\n' >"$home/Test/old-workspace/notes.md"
	printf 'stale\n' >"$home/Test/.ori-data/sessions.db"
	printf 'x\n' >"$home/Test/.DS_Store"
}

# --- applies ----------------------------------------------------------------

expect_applies() { # dir, expected status, label
	local status=0
	run_in "$1" "$server_script" applies >/dev/null 2>&1 || status=$?
	[[ "$status" == "$2" ]] || fail "applies in $3: expected exit $2, got $status"
}
expect_applies "$dev_wt" 1 "ori-agent-dev worktree"
expect_applies "$main_wt" 1 "main checkout"
expect_applies "$feature_wt" 0 "feature worktree"
expect_applies "$fix_wt" 0 "fix worktree"
expect_applies "$other_project" 1 "non-Ori Go project"
expect_applies "$fixture_root" 1 "directory outside any checkout"

# --- start: default root, default args, wipe and seed ----------------------

stale_root
rm -f "$report"
run_in "$feature_wt" "$server_script" start 2>/dev/null || fail "start from a feature worktree"
[[ "$(ls -A "$home/Test")" == ".ori-data" ]] || fail "root was not emptied: $(ls -A "$home/Test" | tr '\n' ' ')"
[[ ! -e "$home/Test/.ori-data/sessions.db" ]] || fail "stale data dir survived the wipe"
[[ "$(report_value args)" == "run ./cmd/server" ]] || fail "default go args: $(report_value args)"
[[ "$(report_value ORI_DATA_DIR)" == "$default_root/.ori-data" ]] || fail "ORI_DATA_DIR: $(report_value ORI_DATA_DIR)"
[[ "$(report_value NO_BROWSER)" == "<unset>" ]] || fail "an Empty start changed NO_BROWSER: $(report_value NO_BROWSER)"
[[ "$(report_value PORT)" == "<unset>" ]] || fail "an Empty start set PORT: $(report_value PORT)"
settings="$home/Test/.ori-data/settings.json"
[[ "$(jq -r .workspace_root "$settings")" == "$default_root" ]] || fail "workspace_root: $(jq -r .workspace_root "$settings")"
[[ "$(jq -r .workspace_root_confirmed "$settings")" == "true" ]] || fail "workspace_root_confirmed not true"
state="$home/Test/.ori-data/app_state.json"
[[ "$(jq -r .onboarding.completed "$state")" == "true" ]] || fail "onboarding not completed"
[[ "$(jq -r .user_name "$state")" == "Casey" ]] || fail "user_name not copied: $(jq -r .user_name "$state")"
[[ "$(jq -r .assistant_name "$state")" == "Pixel" ]] || fail "assistant_name not copied"

# --- start: explicit go args, onboarding opt-out, root overrides ------------

run_in "$feature_wt" "$server_script" start run -race ./cmd/server 2>/dev/null || fail "start with go args"
[[ "$(report_value args)" == "run -race ./cmd/server" ]] || fail "go args passthrough: $(report_value args)"

run_in "$feature_wt" env ORI_BRANCH_ONBOARDING=1 "$server_script" start 2>/dev/null || fail "start with onboarding kept"
[[ -f "$home/Test/.ori-data/settings.json" ]] || fail "settings.json missing with onboarding kept"
[[ ! -e "$home/Test/.ori-data/app_state.json" ]] || fail "app_state.json written although onboarding was kept"

alt_root="$fixture_root/alt-root"
run_in "$feature_wt" env ORI_BRANCH_WORKSPACE_ROOT="$alt_root" "$server_script" start 2>/dev/null || fail "start with ORI_BRANCH_WORKSPACE_ROOT"
[[ -f "$alt_root/.ori-data/settings.json" ]] || fail "ORI_BRANCH_WORKSPACE_ROOT was not used"
[[ "$(report_value ORI_DATA_DIR)" == "$(cd "$alt_root" && pwd -P)/.ori-data" ]] || fail "ORI_DATA_DIR under the override root"

wt_root="$fixture_root/wt-test-dir"
run_in "$feature_wt" env WT_TEST_WORKSPACE_DIR="$wt_root" "$server_script" start 2>/dev/null || fail "start with WT_TEST_WORKSPACE_DIR"
[[ -f "$wt_root/.ori-data/settings.json" ]] || fail "WT_TEST_WORKSPACE_DIR was not used as the fallback root"

# --- start: refusals leave everything untouched -----------------------------

expect_refused() { # root, label
	local status=0
	stale_root
	run_in "$feature_wt" env ORI_BRANCH_WORKSPACE_ROOT="$1" "$server_script" start >/dev/null 2>&1 || status=$?
	[[ "$status" == 2 ]] || fail "$2: expected exit 2, got $status"
	[[ -f "$home/Test/old-workspace/notes.md" ]] || fail "$2: default root was emptied anyway"
}
expect_refused "Test" "relative root"
expect_refused "$home" "home itself"
expect_refused "$home/Ori Workspaces" "real workspaces folder"
expect_refused "$home/Projects/ori/x" "folder under Projects"
expect_refused "$home/Library/Application Support/OriAgent" "real data dir"
expect_refused "/nonexistent-outside-home/x" "folder outside HOME and TMPDIR"
[[ ! -e "$home/Projects" ]] || fail "refused root under Projects was created"
mkdir -p "$fixture_root/a-repo/.git"
expect_refused "$fixture_root/a-repo" "git repository"

stale_root
status=0
run_in "$other_project" "$server_script" start >/dev/null 2>&1 || status=$?
[[ "$status" == 2 ]] || fail "start outside an Ori checkout: expected exit 2, got $status"
[[ -f "$home/Test/old-workspace/notes.md" ]] || fail "start outside an Ori checkout emptied the root"

# --- On Boarded start -------------------------------------------------------
#
# The replay's requests run against this branch's real routes in
# internal/server (TestBranchServerOnBoarded_*). Here, with fake tools only:
# what start hands the server and the replay, and every refusal.

# wait_for_line waits up to 10 s for a line: the replay outlives the exec, so
# its last words arrive after start has returned.
wait_for_line() { # file, fixed text
	for _ in $(seq 1 100); do
		! grep -qF -- "$2" "$1" 2>/dev/null || return 0
		sleep 0.1
	done
	return 1
}

# Spelled out, empty is the default start.
stale_root
rm -f "$report"
run_in "$feature_wt" env ORI_BRANCH_START=empty "$server_script" start 2>/dev/null || fail "start with ORI_BRANCH_START=empty"
[[ ! -e "$home/Test/old-workspace/notes.md" ]] || fail "ORI_BRANCH_START=empty did not empty the root"
[[ "$(report_value args)" == "run ./cmd/server" && "$(report_value NO_BROWSER)" == "<unset>" ]] ||
	fail "ORI_BRANCH_START=empty is not the default start"

# The same wipe, seed and server, with the server's own browser tab held back.
# The replay announces the Default model's names (never the key beside them),
# waits for this script's server, and gives up when it is gone without sending
# a request anywhere.
stale_root
rm -f "$report" "$curl_report"
onboarded_log="$fixture_root/onboarded.log"
run_in "$feature_wt" env ORI_BRANCH_START=onboarded "$server_script" start 2>"$onboarded_log" || fail "On Boarded start"
[[ ! -e "$home/Test/old-workspace/notes.md" ]] || fail "On Boarded did not empty the root"
[[ "$(jq -r .onboarding.completed "$home/Test/.ori-data/app_state.json")" == "true" ]] || fail "On Boarded did not seed onboarding"
[[ "$(report_value args)" == "run ./cmd/server" ]] || fail "On Boarded go args: $(report_value args)"
[[ "$(report_value ORI_DATA_DIR)" == "$default_root/.ori-data" ]] || fail "On Boarded ORI_DATA_DIR: $(report_value ORI_DATA_DIR)"
[[ "$(report_value NO_BROWSER)" == "1" ]] || fail "On Boarded let the server open its own browser tab"
[[ "$(report_value PORT)" == "8765" ]] || fail "On Boarded did not pin the server to the replay's port: $(report_value PORT)"
wait_for_line "$onboarded_log" "its own API hires Pixel on codex/gpt-5.5 and builds the HQ" ||
	fail "the replay did not start: $(cat "$onboarded_log")"
wait_for_line "$onboarded_log" "On Boarded not started: the server stopped before it answered on port 8765. Nothing was hired." ||
	fail "the replay did not give up on a stopped server: $(cat "$onboarded_log")"
[[ ! -e "$curl_report" ]] || fail "the replay sent a request to a server that never answered: $(cat "$curl_report")"
! grep -q "sk-fixture-never-printed" "$onboarded_log" || fail "the key in the real settings was printed"

# A server stopped mid-replay (Ctrl-C) is reported as stopped: its silence is
# not read as nothing being in place.
sleep 0 &
stopped_pid=$!
wait "$stopped_pid"
stopped_line="$(bash -c 'source "$1"; replay_server_pid="$2"; replay_stopped "building the HQ"' branch-server-test "$server_script" "$stopped_pid" 2>&1)"
[[ "$stopped_line" == "branch-server: On Boarded stopped at building the HQ: the server stopped." ]] ||
	fail "a stopped server mid-replay: $stopped_line"

# A checkout whose replay speaks the same contract (v1) runs it, so the
# requests match its routes. It gets the server, the port, the throwaway root,
# the Default model, the assistant's name and whether to open the browser; the
# server listens on that same port.
replay_wt="$fixture_root/worktrees/replay-own"
replay_report="$fixture_root/replay-report"
make_checkout "$replay_wt" feature/replay-own "$ori_module"
mkdir -p "$replay_wt/scripts"
cat >"$replay_wt/scripts/branch-server.sh" <<'STUB'
#!/usr/bin/env bash
on_boarded_replay_v1() { :; }
printf '%s\n' "$@" >"$STUB_REPLAY_REPORT.tmp"
mv "$STUB_REPLAY_REPORT.tmp" "$STUB_REPLAY_REPORT"
STUB
chmod +x "$replay_wt/scripts/branch-server.sh"
expect_replay_args() { # label, expected port, expected browser flag, env..., -- go args...
	local label="$1" port="$2" browser="$3"
	shift 3
	local -a vars=()
	while [[ "$1" != "--" ]]; do
		vars+=("$1")
		shift
	done
	shift
	rm -f "$replay_report" "$report"
	run_in "$replay_wt" env ORI_BRANCH_START=onboarded STUB_REPLAY_REPORT="$replay_report" "${vars[@]}" \
		"$server_script" start "$@" 2>/dev/null || fail "$label: start"
	wait_for_line "$replay_report" "on-boarded-replay-v1" || fail "$label: the checkout's own replay was not run"
	[[ "$(sed -n '1p;3,8p' "$replay_report" | tr '\n' '|')" == "on-boarded-replay-v1|$port|$default_root|codex|gpt-5.5|Pixel|$browser|" ]] ||
		fail "$label: replay arguments $(tr '\n' '|' <"$replay_report")"
	[[ "$(wc -l <"$replay_report" | tr -d ' ')" == 10 ]] || fail "$label: contract v1 has 9 arguments: $(tr '\n' '|' <"$replay_report")"
	[[ "$(report_value PORT)" == "$port" ]] || fail "$label: the server listens on $(report_value PORT), the replay on $port"
}
expect_replay_args "own replay" 8765 1 STUB_UNAME=Darwin --
expect_replay_args "NO_BROWSER" 8765 0 NO_BROWSER=1 --
expect_replay_args "--no-browser" 8765 0 STUB_UNAME=Darwin -- run ./cmd/server --no-browser
expect_replay_args "-no-browser=True" 8765 0 STUB_UNAME=Darwin -- run ./cmd/server -no-browser=True
expect_replay_args "--no-browser=false" 8765 1 STUB_UNAME=Darwin -- run ./cmd/server --no-browser=false
expect_replay_args "sandboxed desktop" 8765 0 ORI_NO_DESKTOP_OPEN=1 --
expect_replay_args "PORT" 9200 1 PORT=9200 --
expect_replay_args "--port N" 9123 1 STUB_UNAME=Darwin -- run ./cmd/server --port 9123
expect_replay_args "-port=N" 9124 1 STUB_UNAME=Darwin -- run ./cmd/server -port=9124
expect_replay_args "PORT beats --port" 9200 1 PORT=9200 -- run ./cmd/server --port 9123

# A checkout whose replay speaks another contract keeps this copy's replay:
# the two never meet on mismatched arguments.
older_wt="$fixture_root/worktrees/replay-unversioned"
make_checkout "$older_wt" feature/replay-unversioned "$ori_module"
mkdir -p "$older_wt/scripts"
sed 's/on_boarded_replay_v1()/on_boarded_replay()/' "$replay_wt/scripts/branch-server.sh" >"$older_wt/scripts/branch-server.sh"
chmod +x "$older_wt/scripts/branch-server.sh"
rm -f "$replay_report"
older_log="$fixture_root/older.log"
run_in "$older_wt" env ORI_BRANCH_START=onboarded STUB_REPLAY_REPORT="$replay_report" "$server_script" start 2>"$older_log" ||
	fail "On Boarded from a checkout with another replay contract"
wait_for_line "$older_log" "On Boarded not started: the server stopped before it answered" ||
	fail "another contract: this copy's replay did not run: $(cat "$older_log")"
[[ ! -e "$replay_report" ]] || fail "another contract: the checkout's replay ran: $(tr '\n' '|' <"$replay_report")"

# Refused before anything is emptied or run, and the key is never printed.
expect_onboarded_refused() { # label, env..., -- go args...
	local label="$1" status=0 out="$fixture_root/refused.log"
	shift
	local -a vars=()
	while [[ "$1" != "--" ]]; do
		vars+=("$1")
		shift
	done
	shift
	stale_root
	rm -f "$report"
	run_in "$feature_wt" env "${vars[@]}" "$server_script" start "$@" >"$out" 2>&1 || status=$?
	[[ "$status" == 2 ]] || fail "$label: expected exit 2, got $status"
	[[ -f "$home/Test/old-workspace/notes.md" ]] || fail "$label: the root was emptied anyway"
	[[ ! -e "$report" ]] || fail "$label: go was run"
	! grep -q "sk-fixture-never-printed" "$out" || fail "$label: the key in the real settings was printed"
}
expect_onboarded_refused "On Boarded keeping the onboarding wizard" ORI_BRANCH_START=onboarded ORI_BRANCH_ONBOARDING=1 --
grep -q "ORI_BRANCH_ONBOARDING" "$fixture_root/refused.log" || fail "the wizard refusal does not name ORI_BRANCH_ONBOARDING"
expect_onboarded_refused "an unknown start" ORI_BRANCH_START=onboard --
expect_onboarded_refused "On Boarded running another go command" ORI_BRANCH_START=onboarded -- test ./...
expect_onboarded_refused "On Boarded building instead of running" ORI_BRANCH_START=onboarded -- build ./cmd/server
expect_onboarded_refused "On Boarded with a port that is not a number" ORI_BRANCH_START=onboarded -- run ./cmd/server --port eighty
cp "$real_settings" "$fixture_root/settings.keep"
printf '{"system_provider":"codex","openai_api_key":"sk-fixture-never-printed"}\n' >"$real_settings"
expect_onboarded_refused "On Boarded without a Default model" ORI_BRANCH_START=onboarded --
rm -f "$real_settings"
expect_onboarded_refused "On Boarded without the real settings" ORI_BRANCH_START=onboarded --
mv "$fixture_root/settings.keep" "$real_settings"

# --- Mac app mode -----------------------------------------------------------

# Stubs: `uname` says Darwin unless STUB_UNAME says otherwise; `open` records
# each argument on its own line, then runs the fake app when asked to (as
# `open -W` waits for the app); the
# checkout's app builder records its arguments and lays out a fake app whose
# executable runs sleep under the executable's own path (macOS kills a copied
# system binary), so a running "app" shows in ps the way the real one does.
cat >"$stub_bin/uname" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "${STUB_UNAME:-Darwin}"
STUB
cat >"$stub_bin/open" <<'STUB'
#!/usr/bin/env bash
: >"$STUB_OPEN_REPORT"
app=""
for arg in "$@"; do
	printf '%s\n' "$arg" >>"$STUB_OPEN_REPORT"
	case "$arg" in
	*.app) app="$arg" ;;
	esac
done
if [[ -n "${STUB_OPEN_RUN_APP:-}" ]]; then
	"$app/Contents/MacOS/ori-agent" 60 &
	wait
fi
sleep "${STUB_OPEN_SECONDS:-0}"
STUB
chmod +x "$stub_bin/uname" "$stub_bin/open"
mkdir -p "$feature_wt/scripts"
cat >"$feature_wt/scripts/mac-app-bundle.sh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$STUB_BUNDLE_REPORT"
mkdir -p "$1/Contents/MacOS"
printf '#!/usr/bin/env bash\nexec -a "$0" sleep "$@"\n' >"$1/Contents/MacOS/ori-agent"
chmod +x "$1/Contents/MacOS/ori-agent"
STUB
chmod +x "$feature_wt/scripts/mac-app-bundle.sh"
mac_app="$feature_wt/build/branch-app/OriAgent Branch.app"

open_has() { # exact line
	grep -qxF -- "$1" "$open_report"
}
reset_mac_reports() {
	rm -f "$report" "$open_report" "$bundle_report"
}

# Default start: built into build/branch-app and opened with the throwaway data
# dir, the port and the checkout as the place of .env (an app starts in /);
# `open` passes the rest of the environment on by itself. go is never run.
stale_root
reset_mac_reports
run_in "$feature_wt" env ORI_BRANCH_MAC_APP=1 "$server_script" start >/dev/null 2>&1 || fail "Mac app start"
[[ ! -e "$report" ]] || fail "Mac app mode ran go: $(cat "$report")"
[[ ! -e "$home/Test/old-workspace/notes.md" ]] || fail "Mac app mode did not empty the root"
[[ -f "$home/Test/.ori-data/settings.json" ]] || fail "Mac app mode did not seed the root"
[[ "$(sed -n 1p "$bundle_report")" == "$mac_app" ]] || fail "app path: $(sed -n 1p "$bundle_report")"
[[ "$(sed -n 2p "$bundle_report")" == "com.ori.ori-agent.branch" ]] || fail "bundle id: $(sed -n 2p "$bundle_report")"
[[ "$(sed -n 3p "$bundle_report")" == "OriAgent Branch" ]] || fail "app name: $(sed -n 3p "$bundle_report")"
open_has "-n" || fail "open without -n"
open_has "-W" || fail "open without -W"
open_has "$mac_app" || fail "open did not get the app"
open_has "ORI_DATA_DIR=$default_root/.ori-data" || fail "open without the throwaway data dir"
open_has "PORT=8765" || fail "open without the default port"
open_has "ORI_DOTENV_DIR=$feature_wt" || fail "open without the checkout as the place of .env"
open_has "$default_root/.ori-data/server.out.log" || fail "output without a terminal does not go to server.out.log"
open_has "$default_root/.ori-data/server.err.log" || fail "errors without a terminal do not go to server.err.log"
! open_has "--args" || fail "open got --args without server flags"
! grep -q '^PATH=' "$open_report" || fail "open got PATH, which it passes on by itself"
! open_has "NO_BROWSER=1" || fail "an Empty Mac app start held back the app's browser tab"

# On Boarded in Mac app mode: the app opens no browser tab by itself; the
# replay runs beside it and stops with it.
stale_root
reset_mac_reports
run_in "$feature_wt" env ORI_BRANCH_MAC_APP=1 ORI_BRANCH_START=onboarded "$server_script" start >/dev/null 2>&1 || fail "On Boarded Mac app start"
[[ ! -e "$report" ]] || fail "On Boarded Mac app mode ran go: $(cat "$report")"
open_has "$mac_app" || fail "On Boarded Mac app: open did not get the app"
open_has "NO_BROWSER=1" || fail "On Boarded Mac app: the app opens its own browser tab"
[[ "$(grep -n -x -F -- "NO_BROWSER=1" "$open_report" | cut -d: -f1)" -lt "$(grep -n -x -F -- "$mac_app" "$open_report" | cut -d: -f1)" ]] ||
	fail "On Boarded Mac app: NO_BROWSER=1 must reach open before the app"

# An instance of the same app that was already running has the same
# executable, so the replay is told to skip it and talk only to the instance
# this open starts. (The checkout's own replay stub records what it is given.)
cp "$feature_wt/scripts/mac-app-bundle.sh" "$replay_wt/scripts/mac-app-bundle.sh"
replay_app="$replay_wt/build/branch-app/OriAgent Branch.app"
STUB_BUNDLE_REPORT="$bundle_report" "$replay_wt/scripts/mac-app-bundle.sh" "$replay_app" com.ori.ori-agent.branch "OriAgent Branch"
"$replay_app/Contents/MacOS/ori-agent" 60 &
earlier_app=$!
# The stand-in is a script that becomes sleep under the app's path, and the
# start below finds earlier instances by that path. On a busy Mac the start
# can list the processes first, so wait until the stand-in shows there.
earlier_app_shows() {
	[[ "$(ps -p "$earlier_app" -o args= 2>/dev/null)" == "$replay_app/Contents/MacOS/ori-agent "* ]]
}
for _ in $(seq 1 100); do
	! earlier_app_shows || break
	sleep 0.1
done
earlier_app_shows || fail "On Boarded Mac app: the earlier instance never showed under the app's path"
stale_root
reset_mac_reports
rm -f "$replay_report"
run_in "$replay_wt" env ORI_BRANCH_MAC_APP=1 ORI_BRANCH_START=onboarded STUB_OPEN_SECONDS=2 STUB_REPLAY_REPORT="$replay_report" \
	"$server_script" start >/dev/null 2>&1 || fail "On Boarded Mac app start beside an earlier instance"
kill "$earlier_app" 2>/dev/null || true
wait "$earlier_app" 2>/dev/null || true
[[ -f "$replay_report" ]] || fail "On Boarded Mac app: the replay was not started"
[[ "$(sed -n 9p "$replay_report")" == "$replay_app/Contents/MacOS/ori-agent" ]] ||
	fail "On Boarded Mac app: the replay's executable is $(sed -n 9p "$replay_report")"
[[ " $(sed -n 10p "$replay_report") " == *" $earlier_app "* ]] ||
	fail "On Boarded Mac app: the earlier instance $earlier_app is not skipped: $(sed -n 10p "$replay_report")"

# Server flags after the package reach the app; the port follows PORT.
reset_mac_reports
run_in "$feature_wt" env ORI_BRANCH_MAC_APP=1 PORT=9123 "$server_script" start run ./cmd/server --verbose --no-browser >/dev/null 2>&1 ||
	fail "Mac app start with server flags"
[[ "$(tail -3 "$open_report" | tr '\n' ' ')" == "--args --verbose --no-browser " ]] || fail "server flags: $(tail -3 "$open_report" | tr '\n' ' ')"
open_has "PORT=9123" || fail "PORT did not reach the app"

# Refusals, before anything is emptied: go flags, another go command, not macOS.
expect_mac_refused() { # label, env..., -- go args...
	local label="$1" status=0
	shift
	local -a vars=()
	while [[ "$1" != "--" ]]; do
		vars+=("$1")
		shift
	done
	shift
	stale_root
	reset_mac_reports
	run_in "$feature_wt" env ORI_BRANCH_MAC_APP=1 "${vars[@]}" "$server_script" start "$@" >/dev/null 2>&1 || status=$?
	[[ "$status" == 2 ]] || fail "$label: expected exit 2, got $status"
	[[ -f "$home/Test/old-workspace/notes.md" ]] || fail "$label: the root was emptied anyway"
	[[ ! -e "$open_report" && ! -e "$bundle_report" ]] || fail "$label: the app was built or opened"
}
expect_mac_refused "go flags" STUB_UNAME=Darwin -- run -race ./cmd/server
expect_mac_refused "another go command" STUB_UNAME=Darwin -- test ./...
expect_mac_refused "not macOS" STUB_UNAME=Linux -- run ./cmd/server

# A checkout from before Mac app mode (fix_wt has no scripts/mac-app-bundle.sh)
# is built by the builder beside the running branch-server.sh, which is how
# the wrapper's ori-agent-dev copy serves older worktrees. Copies of the script
# stand in for that, with and without a builder beside them.
tools_with="$fixture_root/tools-with-builder"
tools_without="$fixture_root/tools-without-builder"
mkdir -p "$tools_with" "$tools_without"
cp "$server_script" "$tools_with/branch-server.sh"
cp "$server_script" "$tools_without/branch-server.sh"
cp "$feature_wt/scripts/mac-app-bundle.sh" "$tools_with/mac-app-bundle.sh"
stale_root
reset_mac_reports
run_in "$fix_wt" env ORI_BRANCH_MAC_APP=1 "$tools_with/branch-server.sh" start >/dev/null 2>&1 || fail "Mac app start from an older checkout"
[[ "$(sed -n 1p "$bundle_report")" == "$fix_wt/build/branch-app/OriAgent Branch.app" ]] ||
	fail "older checkout: app path $(sed -n 1p "$bundle_report")"
open_has "$fix_wt/build/branch-app/OriAgent Branch.app" || fail "older checkout: open did not get its app"

stale_root
reset_mac_reports
status=0
run_in "$fix_wt" env ORI_BRANCH_MAC_APP=1 "$tools_without/branch-server.sh" start >/dev/null 2>&1 || status=$?
[[ "$status" == 2 ]] || fail "no app builder anywhere: expected exit 2, got $status"
[[ -f "$home/Test/old-workspace/notes.md" ]] || fail "no app builder anywhere: the root was emptied anyway"
[[ ! -e "$open_report" ]] || fail "no app builder anywhere: the app was opened"

# Stopping the script stops the app, found by its path: an app opened through
# macOS is not a child of the script. TERM stands in for Ctrl-C, which a
# background job in a script ignores.
app_pids() {
	local pid cmd
	while read -r pid cmd; do
		case "$cmd" in
		"$mac_app/Contents/MacOS/ori-agent" | "$mac_app/Contents/MacOS/ori-agent "*) printf '%s\n' "$pid" ;;
		esac
	done < <(ps -A -o pid= -o args=)
}
reset_mac_reports
(cd "$feature_wt" && exec env -u CLAUDECODE ORI_BRANCH_MAC_APP=1 STUB_OPEN_RUN_APP=1 HOME="$home" PATH="$stub_bin:$PATH" \
	STUB_GO_REPORT="$report" STUB_OPEN_REPORT="$open_report" STUB_BUNDLE_REPORT="$bundle_report" \
	"$server_script" start >/dev/null 2>&1) &
script_pid=$!
for _ in $(seq 1 100); do
	[[ -z "$(app_pids)" ]] || break
	sleep 0.1
done
[[ -n "$(app_pids)" ]] || fail "the fake app never started"
kill -TERM "$script_pid"
status=0
wait "$script_pid" || status=$?
[[ "$status" == 143 ]] || fail "stopped script: expected exit 143, got $status"
[[ -z "$(app_pids)" ]] || fail "the app outlived the script: $(app_pids | tr '\n' ' ')"

# --- the zsh `go` wrapper ---------------------------------------------------

expect_routed() { # dir, expected ORI_DATA_DIR or <unset>, label, go args...
	local dir="$1" expected="$2" label="$3"
	shift 3
	rm -f "$report"
	run_in "$dir" zsh -c 'source "$1"; shift; go "$@"' zsh "$wrapper" "$@" >/dev/null 2>&1 || fail "$label: wrapper exited non-zero"
	[[ "$(report_value ORI_DATA_DIR)" == "$expected" ]] || fail "$label: ORI_DATA_DIR=$(report_value ORI_DATA_DIR)"
}
expect_routed "$feature_wt" "$default_root/.ori-data" "feature worktree" run ./cmd/server
expect_routed "$feature_wt" "$default_root/.ori-data" "feature worktree with flags" run -race ./cmd/server/
expect_routed "$dev_wt" "<unset>" "ori-agent-dev worktree" run ./cmd/server
expect_routed "$main_wt" "<unset>" "main checkout" run ./cmd/server
expect_routed "$other_project" "<unset>" "non-Ori project" run ./cmd/server
expect_routed "$feature_wt" "<unset>" "other package" run ./cmd/menubar
expect_routed "$feature_wt" "<unset>" "other go command" version
[[ "$(report_value args)" == "version" ]] || fail "other go command args: $(report_value args)"

reset_mac_reports
run_in "$feature_wt" env ORI_BRANCH_MAC_APP=1 zsh -c 'source "$1"; go run ./cmd/server' zsh "$wrapper" >/dev/null 2>&1 || fail "Mac app mode through the wrapper"
open_has "$mac_app" || fail "ORI_BRANCH_MAC_APP=1 go run ./cmd/server did not open the app"

rm -f "$report"
run_in "$feature_wt" env ORI_BRANCH_START=onboarded zsh -c 'source "$1"; go run ./cmd/server' zsh "$wrapper" >/dev/null 2>&1 || fail "On Boarded through the wrapper"
[[ "$(report_value NO_BROWSER)" == "1" ]] || fail "ORI_BRANCH_START=onboarded go run ./cmd/server did not start On Boarded"

rm -f "$report"
run_in "$feature_wt" env CLAUDECODE=1 zsh -c 'source "$1"; go run ./cmd/server' zsh "$wrapper" >/dev/null 2>&1 || fail "agent shell: wrapper exited non-zero"
[[ "$(report_value ORI_DATA_DIR)" == "<unset>" ]] || fail "agent shell (CLAUDECODE set) was routed to the throwaway root"

printf 'branch-server tests passed\n'
