#!/usr/bin/env bash
#
# demo-mac-calendars.sh — build the "Calendars on this Mac" stand-in.
#
# wt demo and scripts/demo-server.sh build only the server, and a sandboxed
# server never runs the real calendar helper (the macOS calendar permission
# ignores the sandbox's HOME, so it would read real calendars). This builds
# tests/fixtures/fake-mac-calendars, a program with made-up calendars that
# answers like ori-calendar-helper, and prints the one line that names it:
#
#   ORI_MAC_CALENDAR_HELPER=<path>
#
# Usage:
#   ./scripts/demo-mac-calendars.sh
#   export "$(./scripts/demo-mac-calendars.sh)"; wt demo
#
# The stand-in's starting state comes from the server's environment, chosen
# when the server starts (see the fixture's package comment), for example:
#
#   export "$(./scripts/demo-mac-calendars.sh)"
#   FAKE_MAC_CALENDARS_ACCESS=denied wt demo      # access already refused
#   FAKE_MAC_CALENDARS_SET=none wt demo           # allowed, no calendars
#   FAKE_MAC_CALENDARS_SET=special wt demo        # only Birthdays and a subscribed one
#   FAKE_MAC_CALENDARS_ANSWER=denied wt demo      # "Don't Allow" in the dialog
#
# To give a running server a calendar, as when an account is added in System
# Settings, start it with a named state file and change the set there:
#
#   export FAKE_MAC_CALENDARS_STATE="$TMPDIR/fake-mac-calendars-demo.json"
#   rm -f "$FAKE_MAC_CALENDARS_STATE"              # a kept file wins over the env
#   FAKE_MAC_CALENDARS_SET=none wt demo
#   "$ORI_MAC_CALENDAR_HELPER" set-calendars one   # in another shell, same env
#   "$ORI_MAC_CALENDAR_HELPER" set-calendars broken  # every list fails
#   "$ORI_MAC_CALENDAR_HELPER" set-access denied   # Ori switched off in Settings
#
# Without ORI_MAC_CALENDAR_HELPER, a sandboxed server does not offer the
# connector and starts no helper.

set -euo pipefail

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[[ -n "$repo_root" ]] || {
	echo "must run inside a git worktree" >&2
	exit 2
}

if [[ $# -gt 0 && "$1" != "--build-only" ]]; then
	echo "usage: $0 [--build-only]" >&2
	exit 2
fi

tmp_root="${TMPDIR:-/tmp}"
tmp_root="${tmp_root%/}"
bin_dir="$tmp_root/ori-fake-mac-calendars"
binary="$bin_dir/fake-mac-calendars"

mkdir -p "$bin_dir"
(cd "$repo_root" && go build -o "$binary" ./tests/fixtures/fake-mac-calendars)
echo "ORI_MAC_CALENDAR_HELPER=$binary"
