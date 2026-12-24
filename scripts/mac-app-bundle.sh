#!/usr/bin/env bash
#
# mac-app-bundle.sh — assemble this checkout's server as a small macOS app, the
# way the release does, so macOS treats it as an app and not as the terminal:
# the server is the app's executable, the calendar and contacts helpers sit
# beside it in Contents/Resources, Info.plist carries their usage sentences, and the
# app is signed through build/macos/signing.sh and registered with
# LaunchServices (so System Settings can list it and tccutil can reset it).
#
# Usage (macOS):
#   ./scripts/mac-app-bundle.sh <app path> <bundle id> <name>
#
# The app path must end in .app and sit under this checkout's build/ folder:
# it is deleted and rebuilt. Used by scripts/mac-calendar-check.sh and by the
# branch server's Mac app mode (scripts/branch-server.sh, ORI_BRANCH_MAC_APP=1).
#
# Signing is ad hoc unless ORI_MACOS_SIGNING_IDENTITY names a certificate
# (docs/MACOS_SIGNING.md). Ad hoc, every rebuild is a new app to macOS, which
# then asks again for calendar access; a certificate keeps the permission.

set -euo pipefail

die() {
	echo "mac-app-bundle: $1" >&2
	exit 2
}

[[ $# -eq 3 ]] || die "usage: $0 <app path> <bundle id> <name>"
app="$1"
bundle_id="$2"
name="$3"

[[ "$(uname -s)" == "Darwin" ]] || die "this needs a Mac"
repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || die "run it inside a git worktree"
case "$app" in
*/../* | */./*) die "the app path must not contain . or .. parts: $app" ;;
"$repo_root"/build/*.app) ;;
*) die "the app must be a .app under $repo_root/build/: $app" ;;
esac
[[ "$bundle_id" =~ ^[A-Za-z0-9.-]+$ ]] || die "not a bundle id: $bundle_id"
[[ "$name" =~ ^[A-Za-z0-9\ ._-]+$ ]] || die "the name may use letters, digits, spaces, dots, dashes and underscores: $name"

lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
# The server as the app's executable, so it is what LaunchServices starts; it
# finds the helper in ../Resources exactly as it does in the release app.
(cd "$repo_root" && CGO_ENABLED=0 go build -o "$app/Contents/MacOS/ori-agent" ./cmd/server)
(cd "$repo_root" && go build -o "$app/Contents/Resources/ori-calendar-helper" ./cmd/calendar-helper)
# A branch server carries it and never starts it: internal/isolation.
(cd "$repo_root" && go build -o "$app/Contents/Resources/ori-contacts-helper" ./cmd/contacts-helper)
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
    <string>${name}</string>
    <key>CFBundleDisplayName</key>
    <string>${name}</string>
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
    <key>NSContactsUsageDescription</key>
    <string>Ori looks for numbers you talk to that have no contact, and adds one only when you press Add.</string>
</dict>
</plist>
PLIST
"$repo_root/build/macos/signing.sh" sign "$app" >/dev/null
"$lsregister" -f "$app"
