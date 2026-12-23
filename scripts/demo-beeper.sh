#!/usr/bin/env bash
#
# demo-beeper.sh — build the stand-in Beeper for the HQ's Contacts station.
#
# A demo, test or branch server never talks to the real Beeper Desktop
# (internal/beeper/target.go). Without a stand-in its Contacts station reads
# "Beeper isn't open." This builds tests/fixtures/fake-beeper, which has
# made-up accounts, and prints the program and the variables that point a server
# at it and keep the Mac's real Keychain out of it.
#
# Usage:
#   ./scripts/demo-beeper.sh [port]                  # default 18373
#   "$TMPDIR/ori-fake-beeper/fake-beeper" -port 18373     # in one shell
#   ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=made-up \
#     ORI_BEEPER_STANDIN_PORT=18373 wt demo                # in another
#
# Its own page, http://127.0.0.1:18373/standin, shows the tokens it gave and
# which were revoked, and can end them, give more than was asked, be slow or
# answer nonsense. Start it with -life 1m for a token that runs out by itself.
#
# ORI_BEEPER_STANDIN_PORT holds a port on this Mac and nothing else. A person's
# own Ori ignores it.

set -euo pipefail

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[[ -n "$repo_root" ]] || {
	echo "must run inside a git worktree" >&2
	exit 2
}

port="${1:-18373}"
if [[ $# -gt 1 || ! "$port" =~ ^[0-9]+$ || "$((10#$port))" -eq 23373 ]]; then
	echo "usage: $0 [port]   (any port but Beeper's own, 23373)" >&2
	exit 2
fi

tmp_root="${TMPDIR:-/tmp}"
tmp_root="${tmp_root%/}"
bin_dir="$tmp_root/ori-fake-beeper"

mkdir -p "$bin_dir"
(cd "$repo_root" && go build -o "$bin_dir/fake-beeper" ./tests/fixtures/fake-beeper)
echo "$bin_dir/fake-beeper -port $port"
echo "ORI_BEEPER_STANDIN_PORT=$port"
# A server under another HOME still uses this Mac's Keychain; these keep it out.
echo "ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=made-up"
