#!/bin/bash
# Automated DMG creator for GoReleaser
# This script is called by GoReleaser to create macOS DMG installers
# Usage: ./build/macos/create-dmg.sh <version> <os> <architecture> <dist-dir>
#
# Signing: with ORI_MACOS_SIGNING_IDENTITY and/or ORI_MACOS_SIGNING_P12 (and
# ORI_MACOS_SIGNING_P12_PASSWORD) set, the app is signed with that certificate
# and checked again inside the finished DMG; any failure exits non-zero and
# leaves no DMG. Without them it is signed ad hoc, as before. See
# build/macos/signing.sh and docs/MACOS_SIGNING.md.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

VERSION=$1
OS=$2
ARCH=$3
DIST_DIR=${4:-"dist"}

if [ -z "$VERSION" ] || [ -z "$OS" ] || [ -z "$ARCH" ]; then
    echo "Usage: $0 <version> <os> <architecture> <dist-dir>"
    echo "Example: $0 0.0.11 darwin amd64 dist"
    exit 1
fi

# Only build DMGs for macOS artifacts (GoReleaser invokes publishers for every artifact)
if [ "$OS" != "darwin" ]; then
    echo "ℹ️  Skipping DMG creation - current artifact OS is ${OS} (requires darwin)"
    exit 0
fi

# Normalize architecture strings for manual invocations (e.g., x86_64 -> amd64)
if [ "$ARCH" = "x86_64" ]; then
    ARCH="amd64"
fi

# Optional guard so only the matching arch publisher runs (set via TARGET_ARCH env)
if [ -n "$TARGET_ARCH" ] && [ "$ARCH" != "$TARGET_ARCH" ]; then
    echo "ℹ️  Skipping DMG creation - artifact arch ${ARCH} does not match target ${TARGET_ARCH}"
    exit 0
fi

# Check if this is a macOS build by looking for the menubar binary
# GoReleaser publishers run for all archives, so we need to skip non-macOS ones
MENUBAR_CHECK=$(find "${DIST_DIR}" -path "*/menubar_darwin_${ARCH}*/ori-menubar" -type f 2>/dev/null | head -1)
if [ -z "$MENUBAR_CHECK" ]; then
    echo "ℹ️  Skipping DMG creation - not a macOS build (no menubar binary found)"
    exit 0
fi

# Finder/LaunchServices require numeric bundle versions. Keep the full RC tag
# in the DMG filename and embedded binaries, not CFBundleShortVersionString.
BUNDLE_VERSION="${VERSION#v}"
BUNDLE_VERSION="${BUNDLE_VERSION%%-*}"
if ! [[ "$BUNDLE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "Invalid bundle version: $VERSION" >&2
    exit 1
fi

APP_NAME="Ori Agent"
APP_BUNDLE="OriAgent.app"
DMG_NAME="OriAgent-${VERSION}-${ARCH}.dmg"
BUNDLE_ID="com.ori.ori-agent"
BUILD_DIR="build-dmg-${ARCH}"

echo "🚀 Creating macOS DMG for ${APP_NAME} v${VERSION} (${ARCH})"
echo "=========================================================="

# A run that fails leaves no DMG behind, so nothing half-checked can be
# uploaded. A mounted DMG from the signature check is detached first.
CHECK_MOUNT=""
detach_check_mount() {
    if [ -n "$CHECK_MOUNT" ]; then
        hdiutil detach "$CHECK_MOUNT" -quiet >/dev/null 2>&1 ||
            hdiutil detach "$CHECK_MOUNT" -force -quiet >/dev/null 2>&1 || true
        rmdir "$CHECK_MOUNT" 2>/dev/null || true
        CHECK_MOUNT=""
    fi
}
on_exit() {
    local status=$?
    detach_check_mount
    if [ "$status" -ne 0 ]; then
        rm -f "${DIST_DIR}/${DMG_NAME}"
        echo "❌ ${DMG_NAME} was not made (exit ${status})" >&2
    fi
    exit "$status"
}
trap on_exit EXIT

# Clean up previous builds
echo "🧹 Cleaning up..."
rm -rf "${BUILD_DIR}"
rm -f "${DIST_DIR}/${DMG_NAME}"
sleep 0.1  # brief pause to avoid FS race on rapid reruns

# Extra safety: ensure no leftover files
if [ -d "${BUILD_DIR}" ]; then
    rm -rf "${BUILD_DIR}"
fi

mkdir -p "${BUILD_DIR}"
mkdir -p "${DIST_DIR}"

# Step 1: Create .app bundle structure
echo ""
echo "📦 Creating .app bundle..."
APP_PATH="${BUILD_DIR}/${APP_BUNDLE}"
mkdir -p "${APP_PATH}/Contents/MacOS"
mkdir -p "${APP_PATH}/Contents/Resources"

# Create Info.plist
cat >"${APP_PATH}/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>OriAgent</string>
    <key>CFBundleIdentifier</key>
    <string>${BUNDLE_ID}</string>
    <key>CFBundleName</key>
    <string>${APP_NAME}</string>
    <key>CFBundleDisplayName</key>
    <string>${APP_NAME}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>${BUNDLE_VERSION}</string>
    <key>CFBundleVersion</key>
    <string>${BUNDLE_VERSION}</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>LSUIElement</key>
    <true/>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>NSCalendarsFullAccessUsageDescription</key>
    <string>Ori reads your calendars to show what is coming up.</string>
    <key>NSCalendarsUsageDescription</key>
    <string>Ori reads your calendars to show what is coming up.</string>
</dict>
</plist>
PLIST

# Copy app icon
echo "🎨 Copying app icon..."
ICON_PATH="assets/AppIcon.icns"
mkdir -p "${APP_PATH}/Contents/Resources"
if [ -f "$ICON_PATH" ]; then
    if cp "$ICON_PATH" "${APP_PATH}/Contents/Resources/"; then
        echo "  ✓ Copied icon from: $ICON_PATH"
    else
        echo "  ❌ Failed to copy icon (non-fatal, continuing without icon)"
    fi
else
    echo "  ⚠️  Warning: AppIcon.icns not found at $ICON_PATH (continuing without icon)"
fi

# Copy binaries from dist directory
echo "📦 Copying binaries..."

# Ensure Resources directory exists before copying binaries
mkdir -p "${APP_PATH}/Contents/Resources"

# GoReleaser creates directories with version suffixes like _v1 or _v8.0
# Find the menubar binary
MENUBAR_PATH=$(find "${DIST_DIR}" -path "*/menubar_darwin_${ARCH}*/ori-menubar" -type f | head -1)
if [ -f "$MENUBAR_PATH" ]; then
    # Place menubar in Contents/MacOS so LaunchServices treats it as the app executable
    if cp "$MENUBAR_PATH" "${APP_PATH}/Contents/MacOS/OriAgent"; then
        echo "  ✓ Copied menubar to MacOS from: $MENUBAR_PATH"
    else
        echo "❌ Error: Failed to copy ori-menubar"
        exit 1
    fi
else
    echo "❌ Error: ori-menubar binary not found for architecture ${ARCH}"
    echo "  Searched in: ${DIST_DIR}/menubar_darwin_${ARCH}*/"
    exit 1
fi

# Find the server binary (goreleaser creates server-macos_darwin_* directories)
SERVER_PATH=$(find "${DIST_DIR}" -path "*/server-macos_darwin_${ARCH}*/ori-agent" -type f | head -1)
if [ -f "$SERVER_PATH" ]; then
    if cp "$SERVER_PATH" "${APP_PATH}/Contents/Resources/"; then
        echo "  ✓ Copied server from: $SERVER_PATH"
    else
        echo "❌ Error: Failed to copy ori-agent"
        ls -la "${APP_PATH}/Contents/Resources/" || true
        exit 1
    fi
else
    echo "❌ Error: ori-agent binary not found for architecture ${ARCH}"
    echo "  Searched in: ${DIST_DIR}/server-macos_darwin_${ARCH}*/"
    exit 1
fi

# Find the calendar helper (goreleaser creates calendar-helper_darwin_*
# directories). It goes beside the server, which looks for it there; macOS
# files its calendar permission under the app.
CALENDAR_HELPER_PATH=$(find "${DIST_DIR}" -path "*/calendar-helper_darwin_${ARCH}*/ori-calendar-helper" -type f | head -1)
if [ -f "$CALENDAR_HELPER_PATH" ]; then
    if cp "$CALENDAR_HELPER_PATH" "${APP_PATH}/Contents/Resources/ori-calendar-helper"; then
        echo "  ✓ Copied calendar helper from: $CALENDAR_HELPER_PATH"
    else
        echo "❌ Error: Failed to copy ori-calendar-helper"
        exit 1
    fi
else
    echo "❌ Error: ori-calendar-helper binary not found for architecture ${ARCH}"
    echo "  Searched in: ${DIST_DIR}/calendar-helper_darwin_${ARCH}*/"
    exit 1
fi

# Find the folder picker app (built via scripts/build-folder-picker.sh)
FOLDER_PICKER_PATH=""
if [ -d "bin/ori-folder-picker.app" ]; then
    FOLDER_PICKER_PATH="bin/ori-folder-picker.app"
elif [ -d "cmd/folder-picker/build/bin/ori-folder-picker.app" ]; then
    FOLDER_PICKER_PATH="cmd/folder-picker/build/bin/ori-folder-picker.app"
fi

if [ -n "$FOLDER_PICKER_PATH" ]; then
    if ditto "$FOLDER_PICKER_PATH" "${APP_PATH}/Contents/Resources/ori-folder-picker.app"; then
        echo "  ✓ Copied folder picker from: $FOLDER_PICKER_PATH"
    else
        echo "❌ Error: Failed to copy ori-folder-picker.app"
        exit 1
    fi
else
    echo "❌ Error: ori-folder-picker.app not found (build it with ./scripts/build-folder-picker.sh)"
    exit 1
fi

echo "✅ .app bundle created"

# Verify binaries exist in .app bundle before proceeding
echo ""
echo "🔍 Verifying .app bundle contents..."
if [ ! -f "${APP_PATH}/Contents/MacOS/OriAgent" ]; then
    echo "❌ Error: OriAgent not found in .app bundle"
    ls -la "${APP_PATH}/Contents/MacOS/" || true
    exit 1
fi
if [ ! -f "${APP_PATH}/Contents/Resources/ori-agent" ]; then
    echo "❌ Error: ori-agent not found in .app bundle"
    ls -la "${APP_PATH}/Contents/Resources/" || true
    exit 1
fi
if [ ! -f "${APP_PATH}/Contents/Resources/ori-calendar-helper" ]; then
    echo "❌ Error: ori-calendar-helper not found in .app bundle"
    ls -la "${APP_PATH}/Contents/Resources/" || true
    exit 1
fi
if [ ! -d "${APP_PATH}/Contents/Resources/ori-folder-picker.app" ]; then
    echo "❌ Error: ori-folder-picker.app not found in .app bundle"
    ls -la "${APP_PATH}/Contents/Resources/" || true
    exit 1
fi
echo "✓ All binaries present in .app bundle"

# Step 2: Create DMG staging area
echo ""
echo "🎨 Preparing DMG contents..."
DMG_STAGING="${BUILD_DIR}/dmg-staging"
rm -rf "${DMG_STAGING}"  # Remove any existing staging area
mkdir -p "${DMG_STAGING}"

# Copy app to staging (use ditto for better macOS compatibility)
echo "📋 Copying .app to staging area..."
ditto "${APP_PATH}" "${DMG_STAGING}/OriAgent.app"

# Sign the app as it will ship: nothing changes it after this. With a
# certificate, signing.sh fails rather than fall back to ad hoc, and prints the
# certificate's SHA-1; ad hoc, it prints nothing.
echo "🔐 Signing OriAgent.app..."
if ! SIGNED_SHA1="$("${SCRIPT_DIR}/signing.sh" sign "${DMG_STAGING}/OriAgent.app")"; then
  echo "❌ Error: OriAgent.app could not be signed with the certificate; no DMG is made" >&2
  exit 1
fi
# Asked for a certificate, the check inside the DMG must not be skipped.
if [ -n "${ORI_MACOS_SIGNING_IDENTITY:-}${ORI_MACOS_SIGNING_P12:-}" ] &&
  ! [[ "$SIGNED_SHA1" =~ ^[0-9A-Fa-f]{40}$ ]]; then
  echo "❌ Error: signing reported no certificate SHA-1 (\"${SIGNED_SHA1}\"); no DMG is made" >&2
  exit 1
fi

# Create Applications symlink (remove if exists)
rm -f "${DMG_STAGING}/Applications"
ln -s /Applications "${DMG_STAGING}/Applications"

# Create README
cat >"${DMG_STAGING}/README.txt" <<'README'
Ori Agent Installation
======================

⚠️  IMPORTANT - First Time Installation:
macOS will show "OriAgent is damaged" because this app is not
notarized by Apple. This is normal for open-source software.

To install safely:
1. Drag "OriAgent.app" to the Applications folder
2. Right-click (or Control+click) on "OriAgent.app" in Applications
3. Select "Open" from the menu
4. Click "Open" in the dialog that appears
5. The app will now launch - the menu bar icon will appear

After the first launch, you can open normally by double-clicking.

Features:
• Menu bar app with Start/Stop server controls
• Auto-start on login option
• Quick access to open browser
• Visual server status indicators

The server can be accessed at:
http://localhost:8765

Logs are stored at:
~/Library/Logs/ori-menubar.log
~/Library/Logs/ori-agent.log

Alternative Installation (if right-click doesn't work):
Run this command in Terminal:
xattr -rc /Applications/OriAgent.app

Command Line (Advanced):
For advanced users, a CLI version is also available:
/Applications/OriAgent.app/Contents/Resources/ori-agent

For more information:
https://github.com/johnjallday/ori-agent
README

echo "✅ DMG staging area ready"

# Step 3: Create DMG
echo ""
echo "💿 Creating compressed DMG image..."

# Create compressed DMG
rm -f "${DIST_DIR}/${DMG_NAME}"

# Detach any leftover disk images that could hold hdiutil resources busy.
# This is the most common cause of "hdiutil: create failed - Resource busy"
# on shared/CI runners. Only on a build machine: on a person's Mac the
# attached images are theirs.
if [ "${CI:-}" = "true" ]; then
  hdiutil info | awk '/^image-path/ {print $NF}' | while read -r path; do
    hdiutil detach -force "$path" >/dev/null 2>&1 || true
  done
fi

# hdiutil on shared CI runners flakes intermittently with "Resource busy".
# Retry up to 3 times with backoff.
for attempt in 1 2 3; do
  if hdiutil create \
    -srcfolder "${DMG_STAGING}" \
    -volname "${APP_NAME} ${VERSION}" \
    -fs HFS+ \
    -fsargs "-c c=64,a=16,e=16" \
    -format UDZO \
    -imagekey zlib-level=9 \
    "${DIST_DIR}/${DMG_NAME}"; then
    break
  fi
  if [ "$attempt" -eq 3 ]; then
    echo "❌ hdiutil create failed after 3 attempts" >&2
    exit 1
  fi
  echo "⚠️  hdiutil create failed (attempt ${attempt}/3); retrying after $((attempt * 15))s..." >&2
  rm -f "${DIST_DIR}/${DMG_NAME}"
  sleep $((attempt * 15))
done

# Check the signature again on the copy inside the DMG, which is what users get.
if [ -n "$SIGNED_SHA1" ]; then
  echo ""
  echo "🔍 Checking the signature inside ${DMG_NAME}..."
  CHECK_MOUNT="$(mktemp -d "${TMPDIR:-/tmp}/ori-dmg-check.XXXXXX")"
  if ! hdiutil attach "${DIST_DIR}/${DMG_NAME}" -readonly -nobrowse -noautoopen -mountpoint "$CHECK_MOUNT" -quiet; then
    echo "❌ Error: could not mount ${DMG_NAME} to check its signature" >&2
    exit 1
  fi
  if ! "${SCRIPT_DIR}/signing.sh" check "${CHECK_MOUNT}/OriAgent.app" "$SIGNED_SHA1"; then
    echo "❌ Error: the app inside ${DMG_NAME} fails the signature check" >&2
    exit 1
  fi
  detach_check_mount
fi

# Clean up
rm -rf "${BUILD_DIR}"

echo ""
echo "=========================================="
echo "✅ DMG created successfully!"
echo "=========================================="
echo ""
echo "📍 Location: ${DIST_DIR}/${DMG_NAME}"
ls -lh "${DIST_DIR}/${DMG_NAME}"
echo ""
echo "📊 SHA-256 Checksum:"
shasum -a 256 "${DIST_DIR}/${DMG_NAME}"
echo ""

# Upload DMG to GitHub release so users can download it from the assets list
# This section uses || true to prevent failures from breaking the build
if [ -n "${GITHUB_TOKEN:-}" ]; then
  TAG="$VERSION"
  if [[ "$TAG" != v* ]]; then
    TAG="v$TAG"
  fi

  if command -v gh >/dev/null 2>&1; then
    echo "☁️  Uploading DMG via gh to release ${TAG}..."
    if gh release upload "$TAG" "${DIST_DIR}/${DMG_NAME}" --clobber 2>/dev/null; then
      echo "✅ DMG uploaded to GitHub release (gh)"
    else
      echo "⚠️  gh upload failed, will attempt direct API upload..."
    fi
  fi

  # If gh failed or is unavailable, fall back to GitHub API
  if ! command -v gh >/dev/null 2>&1 || ! gh release view "$TAG" >/dev/null 2>&1 || ! gh release view "$TAG" --json assets >/dev/null 2>&1; then
    echo "☁️  Uploading DMG via GitHub API to release ${TAG}..."
    UPLOAD_URL=$(export TAG="${TAG}" && python3 - <<'PY' || true
import json, os, sys, urllib.request
try:
    tag = os.environ["TAG"]
    token = os.environ["GITHUB_TOKEN"]
    req = urllib.request.Request(f"https://api.github.com/repos/johnjallday/ori-agent/releases/tags/{tag}")
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Accept", "application/vnd.github+json")
    with urllib.request.urlopen(req) as resp:
        data = json.load(resp)
    upload_url = data.get("upload_url", "")
    if upload_url:
        print(upload_url.split("{")[0])
except Exception as e:
    # Silently fail - this is optional functionality
    sys.exit(1)
PY
)

    if [ -n "$UPLOAD_URL" ]; then
      echo "→ Upload URL: $UPLOAD_URL"
      curl -sSf \
        -X POST \
        -H "Authorization: Bearer $GITHUB_TOKEN" \
        -H "Content-Type: application/octet-stream" \
        --data-binary @"${DIST_DIR}/${DMG_NAME}" \
        "${UPLOAD_URL}?name=${DMG_NAME}&label=${APP_NAME}%20${ARCH}" >/dev/null 2>&1 && echo "✅ DMG uploaded to GitHub release (API)" || echo "⚠️  API upload failed (release may not exist yet)"
    else
      echo "⚠️  Could not resolve upload URL for release ${TAG} (release may not exist yet)"
    fi
  fi
else
  echo "⚠️  GITHUB_TOKEN not set, skipping upload of DMG to release assets"
fi
