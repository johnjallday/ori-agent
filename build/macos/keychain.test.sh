#!/bin/bash
# Shows who can read a macOS Keychain entry, and why Ori's entries are not
# tied to its signing certificate. macOS only.
#
#   bash build/macos/keychain.test.sh
#
# If the "second build" case ever starts to read, a tie has become possible:
# see "The Keychain is not protected by signing" in docs/MACOS_SIGNING.md.
#
# It uses made-up values, a throwaway certificate, and a keychain file of its
# own that is named in every call. That file has to be in ~/Library/Keychains:
# macOS gives a keychain made anywhere else an older format without the
# partition list, and there every case passes falsely. The login keychain and
# the default keychain are never used. `security` may show a dialog for the two
# seconds before the check ends it.
set -uo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
    echo "skip: keychain tests need macOS"
    exit 0
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
base="${TMPDIR:-/tmp}"
work="$(mktemp -d "${base%/}/ori-keychaintest.XXXXXX")" || exit 1
[ -d "$work" ] || { echo "could not make a work folder" >&2; exit 1; }
work="$(cd "$work" && pwd -P)"
export TMPDIR="$work/tmp"
mkdir -p "$TMPDIR"
unset ORI_MACOS_SIGNING_IDENTITY ORI_MACOS_SIGNING_P12 ORI_MACOS_SIGNING_P12_PASSWORD GITHUB_ACTIONS

stem="$HOME/Library/Keychains/ori-keychain-check-"
keychain="$stem$$.keychain-db"
service="ori-keychain-check"
list_before="$(security list-keychains -d user)"
default_before="$(security default-keychain -d user 2>/dev/null)"

# Runs a command, ending it after two seconds (status 142).
bounded() { /usr/bin/perl -e 'alarm shift; exec @ARGV or exit 127' 2 "$@"; }

remove_check_keychain() {
    bounded security delete-keychain "$1" >/dev/null 2>&1
    rm -f "$1"
}
finish() {
    "$here/signing.sh" cleanup >/dev/null 2>&1 || true
    remove_check_keychain "$keychain"
    rm -rf "$work"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# What a killed run of this check left behind.
for left in "$stem"*.keychain-db; do
    [ -e "$left" ] || continue
    pid="${left#"$stem"}"
    pid="${pid%.keychain-db}"
    [[ "$pid" =~ ^[0-9]+$ ]] && ! kill -0 "$pid" 2>/dev/null && remove_check_keychain "$left"
done

passed=0
failed=0
expect() { # expect <description> <command...>
    local what="$1"
    shift
    if "$@"; then
        passed=$((passed + 1))
        echo "  ✓ $what"
    else
        failed=$((failed + 1))
        echo "  ✗ $what"
    fi
}

# An app with the server where the release puts it.
build_app() { # build_app <name>
    local contents="$work/$1/Check.app/Contents"
    mkdir -p "$contents/MacOS" "$contents/Resources"
    clang -Wno-deprecated-declarations -DBUILD="\"$1\"" -framework Security -framework CoreFoundation \
        -o "$contents/Resources/ori-agent" "$here/keychain-probe.c" || exit 1
    cp "$contents/Resources/ori-agent" "$contents/MacOS/Check"
    cat >"$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Check</string>
<key>CFBundleIdentifier</key><string>com.ori.keychain-check</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
}
server() { echo "$work/$1/Check.app/Contents/Resources/ori-agent"; }
requirement() { codesign -d -r- "$(server "$1")" 2>/dev/null | sed -n 's/^designated => //p'; }
code_hash() { codesign -dvvv "$(server "$1")" 2>&1 | sed -n 's/^CDHash=//p'; }

"$here/make-signing-certificate.sh" "$work/certs" >/dev/null 2>&1 || { echo "could not make a certificate" >&2; exit 1; }
for build in one two adhoc; do build_app "$build"; done
for build in one two; do
    ORI_MACOS_SIGNING_P12="$work/certs/ori-macos-signing.p12" \
        ORI_MACOS_SIGNING_P12_PASSWORD="$(cat "$work/certs/ori-macos-signing-password.txt")" \
        "$here/signing.sh" sign "$work/$build/Check.app" >/dev/null 2>&1 || { echo "could not sign build $build" >&2; exit 1; }
done
"$here/signing.sh" sign "$work/adhoc/Check.app" >/dev/null 2>&1 || { echo "could not sign ad hoc" >&2; exit 1; }

echo "the builds"
expect "two builds have the same certificate requirement" test -n "$(requirement one)" -a "$(requirement one)" = "$(requirement two)"
expect "and different code" test -n "$(code_hash one)" -a "$(code_hash one)" != "$(code_hash two)"

[ ! -e "$keychain" ] || { echo "$keychain already exists" >&2; exit 1; }
bounded security create-keychain -p check "$keychain"
[ -f "$keychain" ] || { echo "could not make the check's keychain" >&2; exit 1; }
bounded security set-keychain-settings "$keychain"
bounded security unlock-keychain -p check "$keychain"

echo "the keychain"
expect "has the format with a partition list, as a login keychain does" \
    grep -q fade071100000200 <<<"$(xxd -p "$keychain" | tr -d '\n')"

security_reads() { bounded security find-generic-password -s "$service" -a "$1" -w "$keychain" 2>/dev/null; }
build_reads() { bounded "$(server "$1")" read "$keychain" "$2" 2>/dev/null; }
# The build ran, and macOS refused it this entry: -25293 (not authorized) or
# -25308 (a dialog was needed). Any other failure is not a refusal.
build_refused() { # build_refused <build> <account>
    local output
    output="$(bounded "$(server "$1")" read "$keychain" "$2" 2>&1)"
    [[ "$output" == "build $1: status -25293" || "$output" == "build $1: status -25308" ]]
}
security_refused() { # security_refused <account> <value>
    local output status
    output="$(security_reads "$1")"
    status=$?
    [ "$status" -ne 0 ] && [[ "$output" != *"$2"* ]]
}
own_entry() { # own_entry <build>: it can make an entry and read it back
    bounded "$(server "$1")" create "$keychain" "own-$1" "made-up-$1" 2>/dev/null &&
        [ "$(build_reads "$1" "own-$1")" = "made-up-$1" ]
}
names_code_hash() { # names_code_hash <build>: some entry's partition list does
    local lists
    lists="$(bounded security dump-keychain -a "$keychain" 2>/dev/null)"
    [[ "$lists" == *"cdhash:$(code_hash "$1")"* ]]
}

echo "an entry made the way Ori makes them"
bounded security -i <<<"add-generic-password -U -s \"$service\" -a \"today\" -X $(printf made-up-today | xxd -p) \"$keychain\""
expect "security prints it with no dialog" test "$(security_reads today)" = made-up-today
expect "a signed build that calls the Keychain itself is refused" build_refused one today

echo "an entry made by a certificate-signed build itself"
expect "is made" bounded "$(server one)" create "$keychain" tied made-up-tied 2>/dev/null
expect "that build reads it with no dialog" test "$(build_reads one tied)" = made-up-tied
expect "its second list names that build's code hash" names_code_hash one
expect "the other builds work: each reads an entry of its own" eval 'own_entry two && own_entry adhoc'
expect "an ad hoc build is refused" build_refused adhoc tied
expect "security is refused, or waits for a dialog" security_refused tied made-up-tied
expect "a second build with the same certificate is refused: why Ori's entries are not tied" build_refused two tied
expect "while the first build still reads it" test "$(build_reads one tied)" = made-up-tied

remove_check_keychain "$keychain"
echo "afterwards"
expect "no keychain is left" test ! -e "$keychain"
expect "the keychain search list is as it was" test "$(security list-keychains -d user)" = "$list_before"
expect "the default keychain is as it was" test "$(security default-keychain -d user 2>/dev/null)" = "$default_before"

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
