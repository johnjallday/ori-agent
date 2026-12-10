#!/bin/bash
# Build the Apple Silicon release DMG. Decode the tag-only signing certificate
# in a private temporary directory shared with signing.sh's cleanup protocol.
set -euo pipefail

VERSION="${1:?Usage: create-dmgs.sh <version> [dist-dir]}"
DIST_DIR="${2:-dist}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -n "${ORI_MACOS_SIGNING_P12_BASE64:-}" ]; then
    root="${TMPDIR:-/tmp}"
    decoded_dir="$(mktemp -d "${root%/}/ori-signing.XXXXXX")"
    trap 'rm -rf "$decoded_dir"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    if ! printf '%s' "$ORI_MACOS_SIGNING_P12_BASE64" | tr -d '[:space:]' |
        base64 --decode >"$decoded_dir/identity.p12" || [ ! -s "$decoded_dir/identity.p12" ]; then
        echo 'Invalid base64 signing certificate. See docs/MACOS_SIGNING.md.' >&2
        exit 1
    fi
    chmod 600 "$decoded_dir/identity.p12"
    export ORI_MACOS_SIGNING_P12="$decoded_dir/identity.p12"
fi
unset ORI_MACOS_SIGNING_P12_BASE64

"$SCRIPT_DIR/create-dmg.sh" "$VERSION" darwin arm64 "$DIST_DIR"
test -s "$DIST_DIR/OriAgent-${VERSION}-arm64.dmg"
