#!/usr/bin/env bash
# Each journey owns a fresh split-profile wt demo. Never borrow a running app.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
port="${1:-18931}"
journey="${2:-conversion}"
case "$journey" in
	conversion|unavailable|unrelated) ;;
	live)
		: "${ORI_DOCUMENTS_OLLAMA:?Choose an installed local Ollama model for synthetic Documents}"
		export OLLAMA_BASE_URL=http://127.0.0.1:19442
		;;
	music|skip|discovery|large|overview|teach) export LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1 LM_STUDIO_MODEL=ori-synthetic-model ;;
	*) exit 2 ;;
esac
[[ $(uname -s) == Darwin && "$port" =~ ^[0-9]+$ ]] || exit 2
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
	echo "Port $port is busy." >&2
	exit 2
fi
unset WORKSPACE_DIR AGENT_STORE_PATH CODEX_HOME ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY USE_OLLAMA
export ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_OPEN=0 ORI_DEMO_NO_CODEX=1 ORI_KEEP_DEMO_SANDBOX=1 ORI_DEMO_REQUIRE_FREE_PORT=1
# A hidden ancestor deliberately exercises metadata-only mode; never
# special-case the Library policy or manufacture a successful response.
prefix=tmp-collections
if [[ "$journey" == unavailable ]]; then
	mkdir -p .tmp
	prefix=.tmp/collections
fi
run="$(mktemp -d "$(pwd -P)/$prefix.XXXXXX")"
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
	lsof -a -p "$pid" -d cwd -Fn | grep -Fxq "n$home/data" || return 1
	./scripts/stop-demo-server.sh "$port"
	wait "$server" || true
}
trap stop EXIT
spec=tests/documents-folder-collections.spec.ts
[[ "$journey" != teach ]] || spec=tests/documents-teach-manager.spec.ts
phase() {
	./scripts/e2e.sh --wait 120 --port "$port" --env "ORI_COLLECTION_DEMO=$home" \
		--env "ORI_COLLECTION_PHASE=$1" "$spec" -- --retries=0 --reporter=line
}
phase "$journey"
if [[ "$journey" == music || "$journey" == discovery || "$journey" == large || "$journey" == teach ]]; then
	stop
	./scripts/demo-server.sh "$port" "$home" >"$run/restart.log" 2>&1 &
	server=$!
	case "$journey" in
		music) phase restart ;;
		discovery) phase resume ;;
		large) phase continue ;;
		teach) phase teach-restart ;;
	esac
fi
