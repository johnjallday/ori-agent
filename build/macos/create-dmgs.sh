#!/bin/bash
# Builds both Mac DMGs from GoReleaser's dist folder: Intel, then Apple silicon.
#
#   build/macos/create-dmgs.sh <version> [dist-dir]
#
# Both are signed the same way (see create-dmg.sh). For CI the certificate can
# arrive as ORI_MACOS_SIGNING_P12_BASE64 instead of a file; it is decoded into
# a private temporary folder that is removed when this script ends. Exits
# non-zero when either DMG failed, after trying both, and a failed one leaves
# no DMG. The Release workflow and the macOS Build Check both run this.
set -uo pipefail

if [ $# -lt 1 ] || [ -z "$1" ]; then
    echo "Usage: $0 <version> [dist-dir]" >&2
    exit 2
fi
VERSION="$1"
DIST_DIR="${2:-dist}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

error() {
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
        echo "::error::$*"
    else
        echo "❌ $*" >&2
    fi
}

decoded_dir=""
remove_decoded() {
    if [ -n "$decoded_dir" ]; then
        rm -rf "$decoded_dir"
    fi
}
trap remove_decoded EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "${ORI_MACOS_SIGNING_P12_BASE64:-}" ]; then
    root="${TMPDIR:-/tmp}"
    # The prefix lets `signing.sh cleanup` find it after a killed run.
    decoded_dir="$(mktemp -d "${root%/}/ori-signing.XXXXXX")" || {
        error "could not make a private folder for the signing certificate"
        exit 1
    }
    chmod 700 "$decoded_dir"
    if ! printf '%s' "$ORI_MACOS_SIGNING_P12_BASE64" | tr -d '[:space:]' |
        base64 --decode >"$decoded_dir/identity.p12" 2>/dev/null ||
        [ ! -s "$decoded_dir/identity.p12" ]; then
        error "The stored signing certificate (MACOS_SIGNING_P12_BASE64) is not valid base64. See docs/MACOS_SIGNING.md."
        exit 1
    fi
    chmod 600 "$decoded_dir/identity.p12"
    export ORI_MACOS_SIGNING_P12="$decoded_dir/identity.p12"
fi
unset ORI_MACOS_SIGNING_P12_BASE64

# On a build machine, detach images left attached by an earlier DMG (or an
# earlier run); on a person's Mac they may be theirs, so leave them. Then wait
# for diskimages-helper to let go: it can keep holding the previous image's
# resources after hdiutil returns, and the next `hdiutil create` then fails
# with "Resource busy".
settle_disk_images() {
    if [ "${CI:-}" = "true" ]; then
        hdiutil info | grep -E "^/dev/" | awk '{print $1}' | while read -r dev; do
            hdiutil detach "$dev" -force >/dev/null 2>&1 || true
        done
    fi
    for _ in $(seq 1 30); do
        pgrep -x diskimages-help >/dev/null 2>&1 || break
        sleep 1
    done
    sleep 2
}

status=0
echo "Creating DMGs for version $VERSION..."
if ! "$SCRIPT_DIR/create-dmg.sh" "$VERSION" darwin amd64 "$DIST_DIR"; then
    error "The Intel (amd64) DMG was not made"
    status=1
fi

echo "Cleaning up before the next DMG..."
settle_disk_images

if ! "$SCRIPT_DIR/create-dmg.sh" "$VERSION" darwin arm64 "$DIST_DIR"; then
    error "The Apple silicon (arm64) DMG was not made"
    status=1
fi

# create-dmg.sh skips, successfully, an architecture whose programs are not in
# dist; here both are required.
for arch in amd64 arm64; do
    if [ ! -s "$DIST_DIR/OriAgent-${VERSION}-${arch}.dmg" ]; then
        error "OriAgent-${VERSION}-${arch}.dmg is missing"
        status=1
    fi
done

echo "Created DMGs:"
ls -la "$DIST_DIR"/*.dmg 2>/dev/null || echo "No DMGs found"
exit "$status"
