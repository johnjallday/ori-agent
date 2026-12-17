#!/usr/bin/env bash
# Real demo, APFS, owner, parser, ticket events, timer and restart. Simulate
# only the Mac sensors, in a private build that fails closed outside the demo.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
port="${1:-19831}"
[[ $(uname -s) == Darwin && $port =~ ^[0-9]+$ ]] || exit 2
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
  echo "Port $port is busy." >&2
  exit 2
fi
unset WORKSPACE_DIR AGENT_STORE_PATH CODEX_HOME ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY USE_OLLAMA
export ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_OPEN=0 ORI_DEMO_NO_CODEX=1 ORI_KEEP_DEMO_SANDBOX=1 ORI_DEMO_REQUIRE_FREE_PORT=1 ORI_DEV_SCRIPTED_TASK_RUNS=1
run=$(mktemp -d "$(pwd -P)/tmp-away.XXXXXX")
echo "Preserved demo and logs: $run"
export TMPDIR="$run" ORI_AWAY_TEST_ROOT="$run"
python3 - "$run" <<'PY'
import json, pathlib, sys
root = pathlib.Path.cwd()
run = pathlib.Path(sys.argv[1])
(run / 'overlay.json').write_text(json.dumps({'Replace': {
    str(root / 'internal/awayreview/mac_darwin.go'): str(root / 'internal/awayreview/testdata/sensors.go')
}}))
PY
export GOFLAGS="-overlay=$run/overlay.json"
zsh -c 'source scripts/wt.sh && wt demo "$1"' demo "$port" >"$run/demo.log" 2>&1 &
server=$!
for _ in {1..180}; do
  compgen -G "$run/ori-demo.*/.ori-demo-owner" >/dev/null && break
  kill -0 "$server" 2>/dev/null || break
  sleep 1
done
homes=("$run"/ori-demo.*/.ori-demo-owner)
[[ ${#homes[@]} == 1 && -f ${homes[0]} ]] || { echo 'Demo did not start.' >&2; exit 1; }
home="${homes[0]%/*}"
grep -Fxq "worktree=$(pwd -P)" "$home/.ori-demo-owner"
stop() {
  local pid
  pid=$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN) || return 0
  lsof -a -p "$pid" -d cwd -Fn | grep -Fxq "n$home/data" || return 1
  ./scripts/stop-demo-server.sh "$port"
  wait "$server" || true
}
cleanup() {
  stop
  # Never leave a simulated build as the normal workspace binary.
  env -u GOFLAGS go build -o bin/ori-agent ./cmd/server
}
trap cleanup EXIT
phase() {
  ./scripts/e2e.sh --wait 180 --port "$port" --env "ORI_AWAY_DEMO=$home" --env "ORI_AWAY_STEP=$1" tests/away-file-review.spec.ts -- --retries=0 --reporter=line
}
phase activate
phase report
phase interrupt
stop
./scripts/demo-server.sh "$port" "$home" >"$run/restart.log" 2>&1 &
server=$!
phase resume
