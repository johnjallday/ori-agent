#!/usr/bin/env bash
# Real macOS move/Trash + an actual process restart, in one disposable HOME.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
port="${1:-8978}"
[[ $(uname -s) == Darwin && "$port" =~ ^[0-9]+$ ]] || { echo 'Requires macOS and a local port.' >&2; exit 2; }
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
	echo "Port $port is busy." >&2
	exit 2
fi
unset WORKSPACE_DIR AGENT_STORE_PATH CODEX_HOME ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY USE_OLLAMA ORI_DEMO_SPLIT_PROFILE
export ORI_DEMO_OPEN=0 ORI_DEMO_NO_CODEX=1 ORI_KEEP_DEMO_SANDBOX=1 ORI_DEMO_REQUIRE_FREE_PORT=1
run="$(mktemp -d "$(pwd -P)/tmp-desktop-workbench.XXXXXX")"
echo "Preserved fixture and server logs: $run"
TMPDIR="$run" zsh -c 'source scripts/wt.sh && wt demo "$1"' demo "$port" >"$run/demo.log" 2>&1 &
server=$!
for _ in {1..120}; do
	compgen -G "$run/ori-demo.*/.ori-demo-owner" >/dev/null && break
	kill -0 "$server" 2>/dev/null || break
	sleep 1
done
homes=("$run"/ori-demo.*/.ori-demo-owner)
[[ ${#homes[@]} == 1 && -f "${homes[0]}" ]] || { echo 'Demo did not start.' >&2; exit 1; }
home="${homes[0]%/*}"
grep -Fxq "worktree=$(pwd -P)" "$home/.ori-demo-owner"
stop() {
	local pid
	pid="$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN)" || return 0
	lsof -a -p "$pid" -d cwd -Fn | grep -Fxq "n$home" || return 1
	./scripts/stop-demo-server.sh "$port"
	wait "$server" || true
}
trap stop EXIT
phase() {
	./scripts/e2e.sh --wait 120 --port "$port" --env "ORI_DESKTOP_DEMO=$home" \
		--env "ORI_DESKTOP_RESTART=$1" tests/desktop-workbench.spec.ts -- --retries=0 --reporter=line
}
phase 0
stop
./scripts/demo-server.sh "$port" "$home" >"$run/restart.log" 2>&1 &
server=$!
phase 1
