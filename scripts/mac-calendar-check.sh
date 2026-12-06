#!/usr/bin/env bash
#
# mac-calendar-check.sh — the one check of "Calendars on this Mac" that needs a
# person: the real macOS calendar dialog, and this Mac's real calendars.
#
# Every automated test and every demo uses a stand-in. This assembles an app
# the way the release does (the helper beside the server in
# Contents/Resources, the calendar usage sentences in Info.plist, signed
# through build/macos/signing.sh), registers it with LaunchServices so System
# Settings can list it and tccutil can reset it, and opens it the normal way,
# so macOS holds the app responsible rather than the terminal.
#
# Usage (macOS):
#   ./scripts/mac-calendar-check.sh build          assemble the check app
#   ./scripts/mac-calendar-check.sh start [port]   open it (default port 8937)
#   ./scripts/mac-calendar-check.sh stop [port]    stop its server
#   ./scripts/mac-calendar-check.sh cleanup        forget the grant, unregister
#                                                  and delete the app and sandboxes
#
# Then, in a browser: open the printed workspace URL, choose "Calendars on this
# Mac", press Allow access. macOS shows its dialog naming OriAgent with the
# sentence "Ori reads your calendars to show what is coming up." Press Allow:
# the next step lists this Mac's real calendars.
#
# What it touches, and how cleanup undoes it:
#   - The app is "OriAgent.app" with bundle id com.ori.ori-agent.calendar-check,
#     in build/calendar-check/ (gitignored). A grant goes to that id, not to an
#     installed Ori's com.ori.ori-agent, and cleanup runs
#     `tccutil reset Calendar com.ori.ori-agent.calendar-check` before it
#     unregisters and deletes the app (tccutil cannot find an app that is gone).
#   - Its server runs like a demo, with a throwaway HOME and data folder in
#     $TMPDIR, the native secret store and the external MCP import off, but
#     WITHOUT ORI_NO_DESKTOP_OPEN: that switch is exactly what keeps the real
#     helper away from real calendars.

set -euo pipefail

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[[ -n "$repo_root" ]] || {
	echo "must run inside a git worktree" >&2
	exit 2
}
[[ "$(uname -s)" == "Darwin" ]] || {
	echo "this check needs a Mac" >&2
	exit 2
}

bundle_id="com.ori.ori-agent.calendar-check"
check_dir="$repo_root/build/calendar-check"
app="$check_dir/OriAgent.app"
lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
tmp_root="${TMPDIR:-/tmp}"
tmp_root="${tmp_root%/}"

build() {
	rm -rf "$app"
	mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
	# The server as the app's executable, so it is what LaunchServices starts;
	# it finds the helper in ../Resources exactly as it does in the release app.
	(cd "$repo_root" && CGO_ENABLED=0 go build -o "$app/Contents/MacOS/ori-agent" ./cmd/server)
	(cd "$repo_root" && go build -o "$app/Contents/Resources/ori-calendar-helper" ./cmd/calendar-helper)
	cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>ori-agent</string>
    <key>CFBundleIdentifier</key>
    <string>${bundle_id}</string>
    <key>CFBundleName</key>
    <string>OriAgent</string>
    <key>CFBundleDisplayName</key>
    <string>OriAgent</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>0.0.0</string>
    <key>CFBundleVersion</key>
    <string>0.0.0</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSCalendarsFullAccessUsageDescription</key>
    <string>Ori reads your calendars to show what is coming up.</string>
    <key>NSCalendarsUsageDescription</key>
    <string>Ori reads your calendars to show what is coming up.</string>
</dict>
</plist>
PLIST
	# Ad hoc unless a signing certificate is configured, as in a local release.
	"$repo_root/build/macos/signing.sh" sign "$app" >/dev/null
	"$lsregister" -f "$app"
	echo "APP=$app"
}

start() {
	local port="${1:-8937}" sandbox
	[[ -d "$app" ]] || {
		echo "build it first: $0 build" >&2
		exit 1
	}
	if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
		echo "port $port is in use" >&2
		exit 1
	fi
	sandbox="$tmp_root/ori-calendar-check-$port-$$"
	mkdir -p "$sandbox/home/.config" "$sandbox/data"
	[[ -d "$sandbox/data" ]] || {
		echo "could not create $sandbox" >&2
		exit 1
	}
	echo "$sandbox" >>"$check_dir/sandboxes"
	open -n "$app" \
		--env HOME="$sandbox/home" \
		--env XDG_CONFIG_HOME="$sandbox/home/.config" \
		--env ORI_DATA_DIR="$sandbox/data" \
		--env PORT="$port" \
		--env NO_BROWSER=1 \
		--env ORI_DISABLE_NATIVE_SECRET_STORE=1 \
		--env ORI_DISABLE_EXTERNAL_MCP_IMPORT=1
	local base="http://localhost:$port" up=""
	for _ in $(seq 1 120); do
		if curl -fsS "$base/api/onboarding/status" >/dev/null 2>&1; then
			up=1
			break
		fi
		sleep 1
	done
	[[ -n "$up" ]] || {
		echo "the app's server did not answer on $base" >&2
		exit 1
	}
	curl -fsS -X POST "$base/api/onboarding/skip" >/dev/null
	local slug
	slug="$(curl -fsS -X POST "$base/api/workspaces" -H 'Content-Type: application/json' \
		-d '{"name":"Calendar Ops","description":"","template_id":"calendar-ops","create_template_agents":true}' |
		sed -n 's/.*"folder_slug":"\([^"]*\)".*/\1/p' | head -1)"
	echo "SANDBOX=$sandbox"
	echo "URL=$base/workspaces/${slug:-calendar-ops}"
}

stop() {
	"$repo_root/scripts/stop-demo-server.sh" "${1:-8937}"
}

cleanup() {
	tccutil reset Calendar "$bundle_id" || echo "tccutil found nothing to reset for $bundle_id" >&2
	if [[ -d "$app" ]]; then
		"$lsregister" -u "$app" || true
	fi
	if [[ -f "$check_dir/sandboxes" ]]; then
		while IFS= read -r sandbox; do
			case "$sandbox" in
			"$tmp_root"/ori-calendar-check-*) rm -rf "$sandbox" ;;
			esac
		done <"$check_dir/sandboxes"
	fi
	rm -rf "$check_dir"
	echo "removed the check app, its sandboxes and its calendar permission"
}

case "${1:-}" in
build) build ;;
start) start "${2:-}" ;;
stop) stop "${2:-}" ;;
cleanup) cleanup ;;
*)
	echo "usage: $0 build | start [port] | stop [port] | cleanup" >&2
	exit 2
	;;
esac
