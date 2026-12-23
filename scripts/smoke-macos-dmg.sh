#!/bin/bash
# Test the app copied out of a release DMG, never a development binary.
set -euo pipefail

dmg=${1:?expected a DMG path}
tag=${2:?expected its version tag}
[[ "$(uname -sm)" == 'Darwin arm64' ]] || { echo 'Requires Apple Silicon macOS' >&2; exit 1; }
work=$(mktemp -d)
mount="$work/mount"
mkdir "$mount"
trap 'rm -rf "$work"' EXIT
hdiutil attach "$dmg" -readonly -mountpoint "$mount" -nobrowse -quiet
# Do not remove a directory containing a still-mounted volume.
trap 'hdiutil detach "$mount" -quiet && rm -rf "$work"' EXIT
app="$work/OriAgent.app"
ditto "$mount/OriAgent.app" "$app"
hdiutil detach "$mount" -quiet
trap 'rm -rf "$work"' EXIT

for program in MacOS/OriAgent Resources/ori-agent Resources/ori-calendar-helper Resources/ori-contacts-helper Resources/ori-reader \
    Resources/ori-folder-picker.app/Contents/MacOS/ori-folder-picker; do
    binary="$app/Contents/$program"
    test -x "$binary"
    [[ "$(lipo -archs "$binary")" == arm64 ]] || { echo "Expected arm64: $program" >&2; exit 1; }
done
if [[ -n "${SIGNING_IDENTITY:-}" ]]; then
    ./build/macos/signing.sh check "$app" "$SIGNING_IDENTITY"
fi
python3 scripts/smoke-installed.py "$app/Contents/Resources/ori-agent" "$tag"
