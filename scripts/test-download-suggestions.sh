#!/usr/bin/env bash
# Exercise the real Files surface and exclusive renames in an isolated profile.
set -euo pipefail
port="${ORI_SUGGESTION_TEST_PORT:-19764}"
[[ "$port" =~ ^[1-9][0-9]{0,4}$ && "$port" -lt 65535 ]] || { echo 'Choose a free server port below 65535.' >&2; exit 2; }
export ORI_DEMO_SPLIT_PROFILE=1
args=(--workers=1)
live_tests='one proposal in two views|one reviewed move|a collision|acceptance'
unset ORI_SUGGESTION_LIVE_PROVIDER
case "$#:${1:-}" in
  2:--live)
    [[ -n "$2" && -n "${ANTHROPIC_API_KEY:-}" ]] || { echo 'Supply a Claude API model and run via with-keys.' >&2; exit 2; }
    [[ -z "${ANTHROPIC_BASE_URL:-}" || "${ANTHROPIC_BASE_URL%/}" == https://api.anthropic.com ]] || { echo 'The live check requires the direct Claude API endpoint.' >&2; exit 2; }
    unset ORI_SUGGESTION_FIXTURE_PORT
    export ORI_SUGGESTION_LIVE_MODEL="$2"
    args+=(-g "$live_tests")
    ;;
  2:--codex)
    # The signed-in Codex CLI on your own login: the one exception to the
    # isolated profile, as with `wt demo`. Each call is Ori's names-only,
    # tool-free Codex posture; nothing else from the Codex home is sent.
    [[ -n "$2" ]] || { echo 'Supply a Codex model, e.g. gpt-6-luna.' >&2; exit 2; }
    command -v codex >/dev/null || { echo 'Install and sign in to the Codex CLI first.' >&2; exit 2; }
    unset ORI_SUGGESTION_FIXTURE_PORT
    export CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
    export ORI_SUGGESTION_LIVE_PROVIDER=codex ORI_SUGGESTION_LIVE_MODEL="$2"
    args+=(-g "$live_tests")
    ;;
  3:--local)
    case "$2" in ollama|lmstudio|mlx_lm) ;; *) echo 'Choose ollama, lmstudio or mlx_lm.' >&2; exit 2 ;; esac
    [[ -n "$3" ]] || { echo 'Supply the model name loaded in your local server.' >&2; exit 2; }
    unset ORI_SUGGESTION_FIXTURE_PORT
    export ORI_SUGGESTION_LIVE_PROVIDER="$2" ORI_SUGGESTION_LIVE_MODEL="$3"
    args+=(-g "$live_tests")
    ;;
  0:)
    unset ORI_SUGGESTION_LIVE_MODEL
    export ORI_SUGGESTION_FIXTURE_PORT=$((port + 1))
    export ANTHROPIC_BASE_URL="http://127.0.0.1:$ORI_SUGGESTION_FIXTURE_PORT" ANTHROPIC_API_KEY=local-fixture
    ;;
  *) echo 'Usage: test-download-suggestions.sh [--live <Claude API model> | --codex <Codex model> | --local <provider> <model>]' >&2; exit 2 ;;
esac
exec "$(dirname "$0")/e2e-fresh.sh" --port "$port" --sandbox-env ORI_SANDBOX tests/split-view-folder-suggestions.spec.ts -- "${args[@]}"
