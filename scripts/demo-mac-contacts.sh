#!/usr/bin/env bash
#
# demo-mac-contacts.sh — build the stand-in for your Mac's Contacts app.
#
# A demo, test or branch server never starts the real contacts helper
# (internal/maccontacts/host.go): it talks to a stand-in Beeper, so an Add there
# would put made-up people into a real address book. This builds
# tests/fixtures/fake-mac-contacts, which holds made-up contacts and asks macOS
# for nothing, starts it afresh, and prints the line that names it:
#
#   ORI_MAC_CONTACTS_HELPER=<path>
#
# Usage, beside a stand-in Beeper (scripts/demo-beeper.sh):
#   export "$(./scripts/demo-mac-contacts.sh)"; wt demo
#
# It starts with access not asked for. Choose another start when you build it:
#   FAKE_MAC_CONTACTS_ACCESS=allowed ./scripts/demo-mac-contacts.sh
#
# While the server runs, "$ORI_MAC_CONTACTS_HELPER" also takes, among others:
#   show                       everything it holds, with every write
#   set-access denied          Ori switched off in System Settings
#   set-answer denied 5s       "Don't Allow" in the dialog, after five seconds
#   set-fault slow             or crash, garbage, read, refuse, lost, silent, none
#   number card-dana +15550199142   the same number, added by hand
#   birthday card-mina 3       a birthday in three days (or none)
#
# A person's own Ori ignores ORI_MAC_CONTACTS_HELPER.

set -euo pipefail

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[[ -n "$repo_root" ]] || {
	echo "must run inside a git worktree" >&2
	exit 2
}
if [[ $# -gt 0 ]]; then
	echo "usage: $0" >&2
	exit 2
fi

tmp_root="${TMPDIR:-/tmp}"
tmp_root="${tmp_root%/}"
bin_dir="$tmp_root/ori-fake-mac-contacts"
binary="$bin_dir/fake-mac-contacts"

mkdir -p "$bin_dir"
(cd "$repo_root" && go build -o "$binary" ./tests/fixtures/fake-mac-contacts)
# What the last demo left: a made-up address book.
rm -f "$binary.state.json"
"$binary" show >/dev/null
echo "ORI_MAC_CONTACTS_HELPER=$binary"
