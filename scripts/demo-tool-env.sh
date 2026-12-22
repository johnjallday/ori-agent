#!/usr/bin/env bash
#
# demo-tool-env.sh — serve this branch from an isolated sandbox with made-up
# secrets in Ori's environment, to see which of them reach the programs Ori
# starts (internal/childenv). No real key is read or used.
#
# Usage:
#   ./scripts/demo-tool-env.sh [--without-token] [port] [sandbox_dir]
#
# It builds tests/fixtures/env-report-mcp, a stdio MCP server that reports the
# names in its own environment and never a value, and prints its path as
# REPORTER=<path>. Add it in Settings as an MCP server to see its list.
#
# In Ori's environment, all made up:
#   ANTHROPIC_API_KEY, ORI_VAULT_PASSPHRASE   must reach no server and no CLI
#   DEMO_SHELL_ONLY                           reaches a server only when named
#   DEMO_TOOL_TOKEN                           for a server that declares it as
#                                             required; --without-token drops it
#
# The made-up Anthropic key also registers Ori's own `claude` provider, which
# cannot answer with it. Like `wt demo`, the server is given your Codex home so
# the Codex CLI can answer on its own login; ORI_DEMO_NO_CODEX=1 turns that off.

set -euo pipefail

export DEMO_TOOL_TOKEN="made-up-token"
if [[ "${1:-}" == "--without-token" ]]; then
	unset DEMO_TOOL_TOKEN
	shift
fi

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[[ -n "$repo_root" ]] || {
	echo "must run inside a git worktree" >&2
	exit 2
}

tmp_root="${TMPDIR:-/tmp}"
bin_dir="${tmp_root%/}/ori-env-report-mcp"
mkdir -p "$bin_dir"
(cd "$repo_root" && go build -o "$bin_dir/env-report-mcp" ./tests/fixtures/env-report-mcp)
echo "REPORTER=$bin_dir/env-report-mcp"

codex_home="${CODEX_HOME:-${HOME:-}/.codex}"
if [[ "${ORI_DEMO_NO_CODEX:-0}" != 1 && -d "$codex_home" ]]; then
	export CODEX_HOME="$codex_home"
else
	unset CODEX_HOME
fi

unset OPENAI_API_KEY GEMINI_API_KEY USE_OLLAMA
export ANTHROPIC_API_KEY="made-up-key"
export ORI_VAULT_PASSPHRASE="made-up-passphrase"
export DEMO_SHELL_ONLY="made-up-shell-value"
cd "$repo_root"
exec ./scripts/demo-server.sh "${1:-8931}" ${2:+"$2"}
