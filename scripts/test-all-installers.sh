#!/bin/bash
# Build and probe the sole release installer locally; never create a release.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" == 'Darwin arm64' ]] || { echo 'Installer smoke requires Apple Silicon macOS' >&2; exit 1; }

export GORELEASER_CURRENT_TAG=v0.0.0-smoke
WAILS_PLATFORM=darwin/arm64 ./scripts/build-folder-picker.sh
goreleaser build --snapshot --clean --parallelism 1
./build/macos/create-dmgs.sh "${GORELEASER_CURRENT_TAG#v}" dist
bash scripts/smoke-macos-dmg.sh "dist/OriAgent-${GORELEASER_CURRENT_TAG#v}-arm64.dmg" "$GORELEASER_CURRENT_TAG"
