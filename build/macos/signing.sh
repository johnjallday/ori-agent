#!/bin/bash
# Signs OriAgent.app, checks a signed app, and removes what a killed run left.
#
#   build/macos/signing.sh sign <app>           sign <app> and every program in it
#   build/macos/signing.sh check <app> <sha1>   prove <app> is signed by that certificate
#   build/macos/signing.sh cleanup              remove leftover temporary signing keychains
#
# `sign` reads these, all optional:
#
#   ORI_MACOS_SIGNING_IDENTITY       SHA-1 (or exact name) of the certificate to sign with
#   ORI_MACOS_SIGNING_P12            a .p12 from make-signing-certificate.sh
#   ORI_MACOS_SIGNING_P12_PASSWORD   its password
#
# With none of them it signs ad hoc, as Ori's builds always have, and prints
# one line saying so. With an identity or a .p12, signing is required: every
# failure exits non-zero and nothing falls back to ad hoc. A .p12 is imported
# into a temporary keychain that exists only for this run; codesign finds
# identities only in keychains on the search list, so that keychain is on the
# list while signing and is taken off and deleted afterwards, whatever happens.
#
# On success `sign` prints the certificate's SHA-1 on stdout (nothing when ad
# hoc); everything else goes to stderr. docs/MACOS_SIGNING.md has the why.
set -euo pipefail

KEYCHAIN_DIR_PREFIX="ori-signing."
KEYCHAIN_FILE="ori-signing.keychain-db"
# A key that needs a person to click Allow makes codesign wait forever on a
# build machine. Give up instead.
SIGN_TIMEOUT_SECONDS="${ORI_MACOS_SIGNING_TIMEOUT:-120}"

KEYCHAIN=""
KEYCHAIN_DIR=""

log() { echo "$*" >&2; }

fail() {
    echo "❌ signing: $*" >&2
    exit 1
}

temp_root() {
    local root="${TMPDIR:-/tmp}"
    echo "${root%/}"
}

# The user's keychain search list, one path per line.
search_list() {
    security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//'
}

# The current search list, or failure when it cannot be read or is empty: a
# list written back from a failed read would drop the login keychain.
read_search_list() {
    local list
    list="$(search_list)" || return 1
    [ -n "$list" ] || return 1
    printf '%s\n' "$list"
}

# Sets the search list to the paths read from stdin, one per line. Refuses an
# empty list rather than leave the user with none.
set_search_list() {
    local paths=() line
    while IFS= read -r line; do
        [ -n "$line" ] && paths+=("$line")
    done
    if [ "${#paths[@]}" -eq 0 ]; then
        echo "❌ signing: refusing to set an empty keychain search list" >&2
        return 1
    fi
    security list-keychains -d user -s "${paths[@]}"
}

# Is $1 one of this script's temporary keychains?
is_signing_keychain() {
    case "$1" in
    */"$KEYCHAIN_DIR_PREFIX"*/"$KEYCHAIN_FILE") return 0 ;;
    *) return 1 ;;
    esac
}

# The search list's lines ending in $1. Captured, not piped to `grep -q`,
# which under pipefail can report a match as a failure.
list_entries_ending_in() {
    local list
    list="$(read_search_list)" || return 1
    printf '%s\n' "$list" | awk -v tail="$1" 'substr($0, length($0) - length(tail) + 1) == tail'
}

# Takes keychain $1 off the search list and deletes it. Matches on the
# keychain's unique folder name, since the list may spell /var as /private/var.
remove_keychain() {
    local keychain="$1" tail list
    tail="/$(basename "$(dirname "$keychain")")/$KEYCHAIN_FILE"
    list="$(read_search_list)" || return 1
    if [ -n "$(printf '%s\n' "$list" | awk -v tail="$tail" 'substr($0, length($0) - length(tail) + 1) == tail')" ]; then
        printf '%s\n' "$list" | awk -v tail="$tail" 'substr($0, length($0) - length(tail) + 1) != tail' |
            set_search_list || return 1
    fi
    if [ -f "$keychain" ]; then
        security delete-keychain "$keychain" 2>/dev/null || true
    fi
    rm -rf "$(dirname "$keychain")"
    [ -z "$(list_entries_ending_in "$tail")" ] && [ ! -e "$keychain" ]
}

teardown() {
    local status=$?
    trap - EXIT INT TERM
    if [ -n "$KEYCHAIN" ]; then
        if ! remove_keychain "$KEYCHAIN"; then
            echo "❌ signing: could not remove the temporary keychain $KEYCHAIN; run build/macos/signing.sh cleanup" >&2
            status=1
        fi
    elif [ -n "$KEYCHAIN_DIR" ]; then
        rm -rf "$KEYCHAIN_DIR"
    fi
    exit "$status"
}

# Imports the .p12 into a new keychain on the search list. Its password is
# random and lives only in this process.
setup_keychain() {
    local p12="$1" p12_password="$2" keychain_password list
    list="$(read_search_list)" || fail "could not read the keychain search list"
    KEYCHAIN_DIR="$(mktemp -d "$(temp_root)/${KEYCHAIN_DIR_PREFIX}XXXXXX")" || fail "could not make a temporary folder in $(temp_root)"
    [ -d "$KEYCHAIN_DIR" ] || fail "could not make a temporary folder in $(temp_root)"
    KEYCHAIN_DIR="$(cd "$KEYCHAIN_DIR" && pwd -P)"
    chmod 700 "$KEYCHAIN_DIR"
    trap teardown EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM

    keychain_password="$(/usr/bin/openssl rand -hex 32)"
    security create-keychain -p "$keychain_password" "$KEYCHAIN_DIR/$KEYCHAIN_FILE" >/dev/null ||
        fail "could not create a temporary keychain"
    KEYCHAIN="$KEYCHAIN_DIR/$KEYCHAIN_FILE"
    # No lock timeout, and unlocked for this run.
    security set-keychain-settings "$KEYCHAIN"
    security unlock-keychain -p "$keychain_password" "$KEYCHAIN"
    if ! security import "$p12" -k "$KEYCHAIN" -f pkcs12 -P "$p12_password" -T /usr/bin/codesign >/dev/null 2>&1; then
        fail "could not import $(basename "$p12"): wrong password, or not a .p12 made by make-signing-certificate.sh"
    fi
    # Lets codesign use the key without a dialog.
    security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$KEYCHAIN" >/dev/null 2>&1 ||
        fail "could not allow codesign to use the imported key"
    # Ours first, then the list as it was. create-keychain may have added ours
    # already; it is listed once, and nothing else in the list changes.
    { echo "$KEYCHAIN"; printf '%s\n' "$list" | awk -v k="$KEYCHAIN" '$0 != k'; } | set_search_list ||
        fail "could not put the temporary keychain on the search list"
}

# Prints "<SHA-1> <name>" for each code-signing identity in $KEYCHAIN, or on
# the search list when there is no temporary keychain.
list_identities() {
    security find-identity -p codesigning ${KEYCHAIN:+"$KEYCHAIN"} 2>/dev/null |
        awk '/Valid identities only/ { exit }
            /^[[:space:]]*[0-9]+\)[[:space:]]+[0-9A-Fa-f]+[[:space:]]+"/ && length($2) == 40 {
                hash = toupper($2); name = $0
                sub(/^[^"]*"/, "", name); sub(/"[^"]*$/, "", name)
                print hash " " name
            }' | sort -u
}

# Prints the one SHA-1 that identity $1 names (any identity when $1 is empty).
resolve_identity() {
    local wanted="$1" identities matches count where
    identities="$(list_identities)"
    where="${KEYCHAIN:+the .p12}"
    where="${where:-the keychain search list}"
    if [ -z "$wanted" ]; then
        matches="$identities"
    elif [[ "$wanted" =~ ^[0-9A-Fa-f]{40}$ ]]; then
        matches="$(printf '%s\n' "$identities" | awk -v h="$(echo "$wanted" | tr '[:lower:]' '[:upper:]')" '$1 == h')"
    else
        matches="$(printf '%s\n' "$identities" | awk -v n="$wanted" '{ name = $0; sub(/^[^ ]+ /, "", name) } name == n')"
    fi
    count="$(printf '%s\n' "$matches" | awk 'NF' | awk '{ print $1 }' | sort -u | wc -l | tr -d ' ')"
    if [ "$count" -eq 0 ]; then
        fail "no code-signing identity ${wanted:+\"$wanted\" }found in $where"
    fi
    if [ "$count" -gt 1 ]; then
        fail "\"${wanted:-any}\" matches $count identities in $where; name one by its SHA-1"
    fi
    printf '%s\n' "$matches" | awk 'NF { print $1; exit }'
}

# Runs codesign, giving up after SIGN_TIMEOUT_SECONDS. Output is shown only
# when it fails.
run_codesign() {
    local output status=0
    if [ -x /usr/bin/perl ]; then
        output="$(/usr/bin/perl -e 'alarm shift; exec @ARGV or exit 127' "$SIGN_TIMEOUT_SECONDS" codesign "$@" 2>&1)" || status=$?
    else
        output="$(codesign "$@" 2>&1)" || status=$?
    fi
    if [ "$status" -eq 142 ]; then
        log "codesign gave no answer in ${SIGN_TIMEOUT_SECONDS}s: the key is waiting for someone to allow it in a dialog"
    fi
    if [ "$status" -ne 0 ] && [ -n "$output" ]; then
        log "$output"
    fi
    return "$status"
}

bundle_value() {
    /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null
}

is_macho() {
    case "$(file -b "$1" 2>/dev/null)" in
    Mach-O*) return 0 ;;
    *) return 1 ;;
    esac
}

# Nested .app bundles in $1, innermost first.
nested_bundles() {
    find "$1/Contents" -depth -type d -name '*.app' -print0
}

# Mach-O files in $1 outside nested bundles, except the main executable.
loose_programs() {
    local app="$1" main
    main="$app/Contents/MacOS/$(bundle_value "$app" CFBundleExecutable)"
    find "$app/Contents" -type d -name '*.app' -prune -o -type f -print0 |
        while IFS= read -r -d '' f; do
            [ "$f" = "$main" ] && continue
            is_macho "$f" && printf '%s\0' "$f"
        done
}

sign_with_certificate() {
    local app="$1" identity="$2" p12="$3" sha1 name path probe keychain_args=()
    if [ -n "$p12" ]; then
        [ -f "$p12" ] || fail "ORI_MACOS_SIGNING_P12 names $p12, which does not exist"
        if [ -z "${ORI_MACOS_SIGNING_P12_PASSWORD:-}" ]; then
            fail "ORI_MACOS_SIGNING_P12 is set but ORI_MACOS_SIGNING_P12_PASSWORD is empty"
        fi
        local password="$ORI_MACOS_SIGNING_P12_PASSWORD"
        password="${password%$'\n'}"
        password="${password%$'\r'}"
        setup_keychain "$p12" "$password"
        unset password
        keychain_args=(--keychain "$KEYCHAIN")
    else
        KEYCHAIN_DIR="$(mktemp -d "$(temp_root)/${KEYCHAIN_DIR_PREFIX}XXXXXX")" || fail "could not make a temporary folder"
        trap teardown EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
    fi

    sha1="$(resolve_identity "$identity")"
    name="$(list_identities | awk -v h="$sha1" '$1 == h { sub(/^[^ ]+ /, ""); print; exit }')"
    log "🔐 Signing with certificate \"$name\" ($sha1)"

    # Try the key on a scratch copy first, so a key that needs a dialog fails
    # here with a reason instead of halfway through the app.
    probe="${KEYCHAIN_DIR}/signing-probe"
    cp "$app/Contents/MacOS/$(bundle_value "$app" CFBundleExecutable)" "$probe" ||
        fail "$app has no main executable"
    run_codesign --force --sign "$sha1" ${keychain_args[@]+"${keychain_args[@]}"} --timestamp=none "$probe" ||
        fail "codesign cannot use certificate $sha1"
    rm -f "$probe"

    # Inside out: each nested app, innermost first, and then the app itself,
    # each after the loose programs inside it (codesign without --deep signs
    # none of them). Signing a bundle seals everything inside it.
    local bundle
    while IFS= read -r -d '' bundle; do
        while IFS= read -r -d '' path; do
            run_codesign --force --sign "$sha1" ${keychain_args[@]+"${keychain_args[@]}"} --timestamp=none "$path" ||
                fail "could not sign ${path#"$app"/}"
        done < <(loose_programs "$bundle")
        run_codesign --force --sign "$sha1" ${keychain_args[@]+"${keychain_args[@]}"} --timestamp=none "$bundle" ||
            fail "could not sign ${bundle#"$app"/}"
    done < <(nested_bundles "$app"; printf '%s\0' "$app")

    check_app "$app" "$sha1"
    echo "$sha1" >&3
}

sign_ad_hoc() {
    local app="$1" prefix=""
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
        prefix="::warning::"
    fi
    log "${prefix}Signing $(basename "$app") ad hoc: no signing certificate was given, so macOS will ask again for permissions after each update (docs/MACOS_SIGNING.md)"
    if ! run_codesign -s - --force --deep "$app"; then
        log "⚠️  Ad hoc signing failed (continuing, as before)"
    fi
}

cmd_sign() {
    [ $# -eq 1 ] || fail "usage: signing.sh sign <app>"
    local app="${1%/}"
    [ -d "$app/Contents" ] || fail "$app is not an app bundle"
    # stdout carries only the result; everything else goes to stderr.
    exec 3>&1 1>&2
    local identity="${ORI_MACOS_SIGNING_IDENTITY:-}" p12="${ORI_MACOS_SIGNING_P12:-}"
    if [ -z "$identity" ] && [ -z "$p12" ]; then
        sign_ad_hoc "$app"
        return 0
    fi
    sign_with_certificate "$app" "$identity" "$p12"
}

# Each program and nested app in $1 must name certificate $2 in its designated
# requirement, never a code hash, and the app's own requirement must be exactly
# its identifier and that certificate.
check_app() {
    local app="${1%/}" sha1 bundle_id dr expected path output bad=0
    sha1="$(echo "$2" | tr '[:upper:]' '[:lower:]')"
    [[ "$sha1" =~ ^[0-9a-f]{40}$ ]] || fail "\"$2\" is not a certificate SHA-1"
    [ -d "$app/Contents" ] || fail "$app is not an app bundle"

    if ! output="$(codesign --verify --deep --strict --verbose=2 "$app" 2>&1)"; then
        log "$output"
        fail "$(basename "$app") does not pass codesign --verify --deep --strict"
    fi

    bundle_id="$(bundle_value "$app" CFBundleIdentifier)"
    expected="identifier \"$bundle_id\" and certificate leaf = H\"$sha1\""
    dr="$(codesign -d -r- "$app" 2>/dev/null | sed -n 's/^designated => //p')"
    if [ "$dr" != "$expected" ]; then
        log "   designated requirement: ${dr:-none (ad hoc: macOS would know it by its code hash)}"
        log "   expected:               $expected"
        fail "$(basename "$app") is not signed by certificate $sha1"
    fi

    while IFS= read -r -d '' path; do
        if [ -d "$path" ] || is_macho "$path"; then
            dr="$(codesign -d -r- "$path" 2>/dev/null | sed -n 's/^designated => //p')"
            case "$dr" in
            *cdhash*) bad=1 ;;
            *"certificate leaf = H\"$sha1\""*) ;;
            *) bad=1 ;;
            esac
            if [ "$bad" -eq 1 ]; then
                log "   ${path#"$app"/}: ${dr:-ad hoc or unsigned}"
                fail "${path#"$app"/} is not signed by certificate $sha1"
            fi
        fi
    done < <(find "$app/Contents" \( -type d -name '*.app' \) -print0 -o -type f -print0)

    log "✓ $(basename "$app"): every program is signed by certificate $sha1"
}

cmd_check() {
    [ $# -eq 2 ] || fail "usage: signing.sh check <app> <sha1>"
    check_app "$1" "$2"
}

# Is $1 a temporary signing keychain this cleanup may remove: one under this
# TMPDIR, or one whose file is already gone (a dangling list entry)?
is_ours_to_clean() {
    local root="$1" physical_root="$2"
    is_signing_keychain "$3" || return 1
    case "$3" in
    "$root"/* | "$physical_root"/*) return 0 ;;
    esac
    [ ! -e "$3" ]
}

# Removes the temporary signing keychains and decoded certificates a killed
# run left under this TMPDIR: off the search list, deleted, folders gone. A
# run under another TMPDIR is left alone unless its keychain file is already
# gone. Run it only when no signing is in progress under this TMPDIR.
cmd_cleanup() {
    local path found=0 root physical_root list
    root="$(temp_root)"
    physical_root="$(cd "$root" 2>/dev/null && pwd -P)" || physical_root="$root"
    list="$(read_search_list)" || fail "could not read the keychain search list"
    while IFS= read -r path; do
        if is_ours_to_clean "$root" "$physical_root" "$path"; then
            found=1
            remove_keychain "$path" || fail "could not remove $path"
            log "Removed leftover signing keychain $path"
        fi
    done <<<"$list"
    for path in "$root/$KEYCHAIN_DIR_PREFIX"*; do
        [ -e "$path" ] || continue
        found=1
        if [ -f "$path/$KEYCHAIN_FILE" ]; then
            remove_keychain "$path/$KEYCHAIN_FILE" || fail "could not remove $path"
        else
            rm -rf "$path"
        fi
        log "Removed leftover signing folder $path"
    done
    list="$(read_search_list)" || fail "could not read the keychain search list"
    while IFS= read -r path; do
        if is_ours_to_clean "$root" "$physical_root" "$path"; then
            fail "temporary signing keychain $path is still on the search list"
        fi
    done <<<"$list"
    [ "$found" -eq 1 ] || log "No signing leftovers on this machine."
}

case "${1:-}" in
sign) shift && cmd_sign "$@" ;;
check) shift && cmd_check "$@" ;;
cleanup) shift && cmd_cleanup "$@" ;;
*)
    sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2
    exit 2
    ;;
esac
