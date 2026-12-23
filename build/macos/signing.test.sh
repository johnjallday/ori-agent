#!/bin/bash
# Tests make-signing-certificate.sh and signing.sh on a tiny app. macOS only.
#
#   bash build/macos/signing.test.sh
#
# It makes a throwaway certificate in a temporary folder. While a case signs,
# a temporary keychain is on the user's keychain search list; after every
# case the list must be exactly what it was before, with nothing left behind.
# It never touches the login keychain.
set -uo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
    echo "skip: signing tests need macOS"
    exit 0
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
make_cert="$here/make-signing-certificate.sh"
signing="$here/signing.sh"

base="${TMPDIR:-/tmp}"
work="$(mktemp -d "${base%/}/ori-signtest.XXXXXX")" || exit 1
[ -d "$work" ] || { echo "could not make a work folder" >&2; exit 1; }
work="$(cd "$work" && pwd -P)"
# The scripts keep their temporary keychains under TMPDIR; give them their own.
export TMPDIR="$work/tmp"
mkdir -p "$TMPDIR" "$work/fakebin"
unset ORI_MACOS_SIGNING_IDENTITY ORI_MACOS_SIGNING_P12 ORI_MACOS_SIGNING_P12_PASSWORD GITHUB_ACTIONS

list_before="$(security list-keychains -d user)"

finish() {
    "$signing" cleanup >/dev/null 2>&1 || true
    rm -rf "$work"
}
trap finish EXIT

passed=0
failed=0
ok() {
    passed=$((passed + 1))
    echo "  ✓ $1"
}
bad() {
    failed=$((failed + 1))
    echo "  ✗ $1"
    shift
    for line in "$@"; do echo "      $line"; done
}
expect() { # expect <description> <command...>
    local what="$1"
    shift
    if "$@"; then ok "$what"; else bad "$what"; fi
}

list_restored() { [ "$(security list-keychains -d user)" = "$list_before" ]; }
no_leftovers() { ! ls -d "$TMPDIR"/ori-signing.* >/dev/null 2>&1; }
after_run() { # after_run <case>
    expect "$1: keychain search list is as it was" list_restored
    expect "$1: no temporary keychain or folder left" no_leftovers
}

sha1_of() { /usr/bin/openssl x509 -in "$1" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g'; }
designated() { codesign -d -r- "$1" 2>/dev/null | sed -n 's/^designated => //p'; }

write_plist() { # write_plist <app> <executable> <identifier>
    cat >"$1/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$2</string>
<key>CFBundleIdentifier</key><string>$3</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
}

# An app shaped like OriAgent.app: a main program, a loose program and a
# nested app in Resources, and a file that is not a program.
printf '#include <stdio.h>\nint main(void){puts(BUILD);return 0;}\n' >"$work/prog.c"
build_app() { # build_app <app> <build-tag>
    local app="$1"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/Nested.app/Contents/MacOS"
    clang -DBUILD="\"$2\"" -o "$app/Contents/MacOS/Fake" "$work/prog.c"
    clang -DBUILD="\"$2-helper\"" -o "$app/Contents/Resources/helper" "$work/prog.c"
    clang -DBUILD="\"$2-nested\"" -o "$app/Contents/Resources/Nested.app/Contents/MacOS/Nested" "$work/prog.c"
    write_plist "$app" Fake com.ori.signing-test
    write_plist "$app/Contents/Resources/Nested.app" Nested com.ori.signing-test.nested
    echo "not a program" >"$app/Contents/Resources/data.txt"
}

echo "make-signing-certificate.sh"

# A Homebrew-style openssl first on the PATH must not be used.
cat >"$work/fakebin/openssl" <<'FAKE'
#!/bin/sh
echo "fake openssl must not run" >&2
exit 1
FAKE
chmod +x "$work/fakebin/openssl"

certs="$work/certs"
out="$(PATH="$work/fakebin:$PATH" "$make_cert" "$certs" 2>"$work/cert.err")"
status=$?
if [ "$status" -eq 0 ]; then ok "makes a certificate into a missing folder, ignoring openssl on the PATH"; else bad "makes a certificate" "$(cat "$work/cert.err")"; fi
p12="$certs/ori-macos-signing.p12"
password="$(cat "$certs/ori-macos-signing-password.txt" 2>/dev/null)"
cert_sha1="$(sha1_of "$certs/ori-macos-signing-certificate.pem")"
expect "writes the .p12, its password and the certificate" test -s "$p12" -a -s "$certs/ori-macos-signing-password.txt" -a -s "$certs/ori-macos-signing-certificate.pem"
expect "the folder and files are private" test "$(stat -f %Lp "$certs")" = 700 -a "$(stat -f %Lp "$p12")" = 600 -a "$(stat -f %Lp "$certs/ori-macos-signing-password.txt")" = 600
expect "leaves no plaintext key behind" test -z "$(ls -A "$certs" | grep -v -e '^ori-macos-signing.p12$' -e '^ori-macos-signing-password.txt$' -e '^ori-macos-signing-certificate.pem$')"
expect "prints the SHA-1 and how to switch signing on" grep -q "gh variable set MACOS_SIGNING_IDENTITY --body $cert_sha1" <<<"$out"
expect "never prints the key or the password" test -n "$password" -a -z "$(grep -e 'PRIVATE KEY' -e "$password" <<<"$out$(cat "$work/cert.err")")"
expect "the certificate is for code signing only" sh -c "/usr/bin/openssl x509 -in '$certs/ori-macos-signing-certificate.pem' -noout -text | grep -q 'Code Signing'"
year="$(/usr/bin/openssl x509 -in "$certs/ori-macos-signing-certificate.pem" -noout -enddate | awk '{ print $4 }')"
expect "it is valid for 20 years ($year)" test "$year" -ge $(($(date -u +%Y) + 19)) -a "$year" -lt 2050

sum_before="$(shasum "$p12")"
"$make_cert" "$certs" >/dev/null 2>"$work/again.err"
expect "refuses to overwrite an existing certificate" test $? -ne 0 -a "$(shasum "$p12")" = "$sum_before"
expect "says why it refused" grep -q "already exists" "$work/again.err"

git init -q "$work/repo"
"$make_cert" "$work/repo/certs" >/dev/null 2>&1
expect "refuses a folder inside a git checkout, without making it" test $? -ne 0 -a ! -e "$work/repo/certs"
"$make_cert" "$work/no/such/parent" >/dev/null 2>&1
expect "refuses a folder whose parent is missing" test $? -ne 0 -a ! -e "$work/no"
"$make_cert" >/dev/null 2>&1
expect "refuses to run without a folder" test $? -eq 2

echo "signing.sh"

export ORI_MACOS_SIGNING_P12_PASSWORD="$password"

app="$work/a/Fake.app"
build_app "$app" one
sha1="$(ORI_MACOS_SIGNING_P12="$p12" "$signing" sign "$app" 2>"$work/sign.err")"
status=$?
if [ "$status" -eq 0 ] && [ "$sha1" = "$cert_sha1" ]; then ok "signs with the .p12 and prints its SHA-1"; else bad "signs with the .p12" "exit $status, stdout '$sha1'" "$(cat "$work/sign.err")"; fi
lower="$(echo "$cert_sha1" | tr '[:upper:]' '[:lower:]')"
expect "the app's designated requirement names the certificate" test "$(designated "$app")" = "identifier \"com.ori.signing-test\" and certificate leaf = H\"$lower\""
expect "the loose program is signed by it" grep -q "certificate leaf = H\"$lower\"" <<<"$(designated "$app/Contents/Resources/helper")"
expect "the nested app is signed by it" grep -q "certificate leaf = H\"$lower\"" <<<"$(designated "$app/Contents/Resources/Nested.app")"
expect "check passes" "$signing" check "$app" "$cert_sha1" 2>/dev/null
after_run "signed"

app2="$work/b/Fake.app"
build_app "$app2" two
sha1="$(ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_IDENTITY="$lower" "$signing" sign "$app2" 2>/dev/null)"
expect "a second build, different code, same identity by SHA-1" test "$sha1" = "$cert_sha1"
expect "both builds have the same designated requirement" test "$(designated "$app2")" = "$(designated "$app")"
expect "while their code differs" test "$(codesign -dvvv "$app" 2>&1 | grep ^CDHash=)" != "$(codesign -dvvv "$app2" 2>&1 | grep ^CDHash=)"
after_run "second build"

sha1="$(ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_IDENTITY="Ori Agent Release Signing" "$signing" sign "$app2" 2>/dev/null)"
expect "re-signs an already signed app, identity by name" test "$sha1" = "$cert_sha1"
after_run "re-signed"

app3="$work/c/Fake.app"
build_app "$app3" three
sha1="$(ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_IDENTITY="No Such Certificate" "$signing" sign "$app3" 2>"$work/sign.err")"
expect "an identity that is not in the .p12 fails" test $? -ne 0 -a -z "$sha1"
expect "and says it was not found" grep -q 'no code-signing identity "No Such Certificate" found' "$work/sign.err"
expect "and leaves the app not signed by a certificate" sh -c "! '$signing' check '$app3' '$cert_sha1' 2>/dev/null"
after_run "unknown identity"

ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_P12_PASSWORD="wrong" "$signing" sign "$app3" >/dev/null 2>"$work/sign.err"
expect "a wrong password fails" test $? -ne 0
expect "and says why" grep -q "could not import" "$work/sign.err"
after_run "wrong password"

head -c 2000 /dev/urandom >"$work/damaged.p12"
ORI_MACOS_SIGNING_P12="$work/damaged.p12" "$signing" sign "$app3" >/dev/null 2>&1
expect "a damaged .p12 fails" test $? -ne 0
after_run "damaged .p12"

ORI_MACOS_SIGNING_P12="$work/missing.p12" "$signing" sign "$app3" >/dev/null 2>&1
expect "a missing .p12 fails" test $? -ne 0
ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_P12_PASSWORD="" "$signing" sign "$app3" >/dev/null 2>&1
expect "a .p12 with no password fails" test $? -ne 0
ORI_MACOS_SIGNING_IDENTITY="$cert_sha1" "$signing" sign "$app3" >/dev/null 2>"$work/sign.err"
expect "an identity with no .p12 and not in any keychain fails" test $? -ne 0
expect "and says where it looked" grep -q "keychain search list" "$work/sign.err"
after_run "no .p12"

adhoc="$work/d/Fake.app"
build_app "$adhoc" four
sha1="$("$signing" sign "$adhoc" 2>"$work/adhoc.err")"
expect "with no certificate it signs ad hoc and succeeds" test $? -eq 0 -a -z "$sha1"
expect "and prints exactly one line saying so" test "$(wc -l <"$work/adhoc.err" | tr -d ' ')" = 1 -a -n "$(grep 'ad hoc' "$work/adhoc.err")"
expect "an ad hoc app is known by its code hash" grep -q cdhash <<<"$(codesign -d -r- "$adhoc" 2>&1)"
expect "check refuses an ad hoc app" sh -c "! '$signing' check '$adhoc' '$cert_sha1' 2>/dev/null"
GITHUB_ACTIONS=true "$signing" sign "$adhoc" 2>"$work/adhoc.err" >/dev/null
expect "on GitHub that line is a warning annotation" grep -q '^::warning::Signing Fake.app ad hoc' "$work/adhoc.err"

echo "changed after signing" >>"$app/Contents/Resources/data.txt"
expect "check refuses an app changed after signing" sh -c "! '$signing' check '$app' '$cert_sha1' 2>/dev/null"
expect "check refuses another certificate" sh -c "! '$signing' check '$app2' 0000000000000000000000000000000000000000 2>/dev/null"

# A key that waits for a dialog: codesign never answers.
cat >"$work/fakebin/codesign" <<'FAKE'
#!/bin/sh
exec sleep 60
FAKE
chmod +x "$work/fakebin/codesign"
started=$(date +%s)
PATH="$work/fakebin:$PATH" ORI_MACOS_SIGNING_TIMEOUT=2 ORI_MACOS_SIGNING_P12="$p12" "$signing" sign "$app3" >/dev/null 2>"$work/sign.err"
status=$?
elapsed=$(($(date +%s) - started))
expect "a key that waits for a dialog fails instead of hanging (${elapsed}s)" test "$status" -ne 0 -a "$elapsed" -lt 30
expect "and says a dialog is waiting" grep -q "dialog" "$work/sign.err"
after_run "dialog"

# A run killed outright leaves its keychain on the list. The next run must
# still sign, and cleanup must remove what was left.
PATH="$work/fakebin:$PATH" ORI_MACOS_SIGNING_TIMEOUT=600 ORI_MACOS_SIGNING_P12="$p12" "$signing" sign "$app3" >/dev/null 2>&1 &
victim=$!
for _ in $(seq 1 100); do
    security list-keychains -d user | grep -q "$TMPDIR" && break
    sleep 0.2
done
# Its stand-in codesign (a sleep, its output on /dev/null) ends by itself.
kill -9 "$victim" 2>/dev/null
wait "$victim" 2>/dev/null
expect "a killed run leaves its keychain on the list (the case being tested)" sh -c "security list-keychains -d user | grep -q '$TMPDIR'"
sha1="$(ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_IDENTITY="$cert_sha1" "$signing" sign "$app3" 2>"$work/sign.err")"
if [ "$sha1" = "$cert_sha1" ]; then ok "a rerun over a killed run's leftovers still signs"; else bad "a rerun over leftovers still signs" "$(cat "$work/sign.err")"; fi
"$signing" cleanup >/dev/null 2>&1
expect "cleanup removes the killed run's keychain" test $? -eq 0
after_run "cleanup"

echo "create-dmg.sh and create-dmgs.sh"

# A GoReleaser-shaped dist with tiny programs, and a folder picker, in a
# working folder of its own: create-dmg.sh reads bin/ and writes build-dmg-*
# relative to where it runs.
unset GITHUB_TOKEN GH_TOKEN
dmgwork="$work/dmg"
mkdir -p "$dmgwork/bin"
build_app "$dmgwork/bin/ori-folder-picker.app" picker
for arch in amd64 arm64; do
    mkdir -p "$dmgwork/dist/menubar_darwin_${arch}_v1" "$dmgwork/dist/server-macos_darwin_${arch}_v1" "$dmgwork/dist/calendar-helper_darwin_${arch}_v1" "$dmgwork/dist/contacts-helper_darwin_${arch}_v1"
    clang -DBUILD="\"menubar-$arch\"" -o "$dmgwork/dist/menubar_darwin_${arch}_v1/ori-menubar" "$work/prog.c"
    clang -DBUILD="\"server-$arch\"" -o "$dmgwork/dist/server-macos_darwin_${arch}_v1/ori-agent" "$work/prog.c"
    clang -DBUILD="\"calendar-helper-$arch\"" -o "$dmgwork/dist/calendar-helper_darwin_${arch}_v1/ori-calendar-helper" "$work/prog.c"
    clang -DBUILD="\"contacts-helper-$arch\"" -o "$dmgwork/dist/contacts-helper_darwin_${arch}_v1/ori-contacts-helper" "$work/prog.c"
done
expect_or_show() { # expect_or_show <output-file> <description> <command...>
    local out="$1" what="$2"
    shift 2
    if "$@"; then ok "$what"; else bad "$what" "$(tail -n 12 "$out")"; fi
}
dmg() { (cd "$dmgwork" && "$here/create-dmg.sh" "$1" darwin arm64 dist); }
dmgs() { (cd "$dmgwork" && "$here/create-dmgs.sh" "$1" dist); }

ORI_MACOS_SIGNING_P12="$p12" dmg 1.0.1 >"$work/dmg.out" 2>&1
expect_or_show "$work/dmg.out" "create-dmg.sh with the .p12 makes a DMG" test $? -eq 0 -a -s "$dmgwork/dist/OriAgent-1.0.1-arm64.dmg"
expect "and checks the app before and inside the DMG" test "$(grep -c 'every program is signed' "$work/dmg.out")" = 2
after_run "create-dmg.sh signed"

echo "stale" >"$dmgwork/dist/OriAgent-1.0.2-arm64.dmg"
ORI_MACOS_SIGNING_P12="$p12" ORI_MACOS_SIGNING_IDENTITY="No Such Certificate" dmg 1.0.2 >/dev/null 2>&1
expect "an unknown identity fails and leaves no DMG, not even an older one" test $? -ne 0 -a ! -e "$dmgwork/dist/OriAgent-1.0.2-arm64.dmg"
after_run "create-dmg.sh unknown identity"

# The DMG is made, then its check cannot run: it must be deleted.
mkdir -p "$work/fakehdiutil"
cat >"$work/fakehdiutil/hdiutil" <<'FAKE'
#!/bin/sh
if [ "$1" = attach ]; then
    echo "fake hdiutil: attach refused" >&2
    exit 1
fi
exec /usr/bin/hdiutil "$@"
FAKE
chmod +x "$work/fakehdiutil/hdiutil"
PATH="$work/fakehdiutil:$PATH" ORI_MACOS_SIGNING_P12="$p12" dmg 1.0.3 >"$work/dmg.out" 2>&1
expect "a DMG whose signature check fails is deleted" test $? -ne 0 -a ! -e "$dmgwork/dist/OriAgent-1.0.3-arm64.dmg"
expect "and it says the DMG was not made" grep -q "OriAgent-1.0.3-arm64.dmg was not made" "$work/dmg.out"
after_run "create-dmg.sh check fails"

dmg 1.0.4 >"$work/dmg.out" 2>&1
expect "create-dmg.sh with no certificate makes an ad hoc DMG" test $? -eq 0 -a -s "$dmgwork/dist/OriAgent-1.0.4-arm64.dmg"
expect "and says so in one line" test "$(grep -c 'ad hoc' "$work/dmg.out")" = 1
mnt="$work/mnt-104"
mkdir -p "$mnt"
if hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$dmgwork/dist/OriAgent-1.0.4-arm64.dmg" >/dev/null 2>&1; then
    expect "the supervised browser ships beside the server" test -x "$mnt/OriAgent.app/Contents/Resources/ori-reader"
    expect "the calendar helper ships beside the server" test -x "$mnt/OriAgent.app/Contents/Resources/ori-calendar-helper"
    expect "and the app says why it asks for calendars" sh -c "/usr/libexec/PlistBuddy -c 'Print :NSCalendarsFullAccessUsageDescription' '$mnt/OriAgent.app/Contents/Info.plist' | grep -q 'Ori reads your calendars to show what is coming up.'"
    expect "under both usage keys" sh -c "/usr/libexec/PlistBuddy -c 'Print :NSCalendarsUsageDescription' '$mnt/OriAgent.app/Contents/Info.plist' | grep -q 'Ori reads your calendars'"
    expect "the contacts helper ships beside the server" test -x "$mnt/OriAgent.app/Contents/Resources/ori-contacts-helper"
    expect "and the app says why it asks for contacts" sh -c "/usr/libexec/PlistBuddy -c 'Print :NSContactsUsageDescription' '$mnt/OriAgent.app/Contents/Info.plist' | grep -q 'adds one only when you press Add.'"
    hdiutil detach "$mnt" >/dev/null 2>&1 || true
else
    bad "the ad hoc DMG mounts for inspection" "hdiutil attach failed"
fi

mv "$dmgwork/dist/calendar-helper_darwin_arm64_v1" "$work/helper-aside"
dmg 1.0.9 >"$work/dmg.out" 2>&1
expect "a dist without the calendar helper fails with no DMG" test $? -ne 0 -a ! -e "$dmgwork/dist/OriAgent-1.0.9-arm64.dmg"
expect "and names what is missing" grep -q "ori-calendar-helper binary not found" "$work/dmg.out"
mv "$work/helper-aside" "$dmgwork/dist/calendar-helper_darwin_arm64_v1"

mv "$dmgwork/dist/contacts-helper_darwin_arm64_v1" "$work/helper-aside"
dmg 1.0.10 >"$work/dmg.out" 2>&1
expect "a dist without the contacts helper fails with no DMG" test $? -ne 0 -a ! -e "$dmgwork/dist/OriAgent-1.0.10-arm64.dmg"
expect "and names what is missing" grep -q "ori-contacts-helper binary not found" "$work/dmg.out"
mv "$work/helper-aside" "$dmgwork/dist/contacts-helper_darwin_arm64_v1"

ORI_MACOS_SIGNING_IDENTITY="$cert_sha1" ORI_MACOS_SIGNING_P12_BASE64="$(base64 -i "$p12")" dmgs 1.0.5 >"$work/dmgs.out" 2>&1
expect_or_show "$work/dmgs.out" "only the arm64 DMG is signed from a base64 certificate" test $? -eq 0 -a ! -e "$dmgwork/dist/OriAgent-1.0.5-amd64.dmg" -a -s "$dmgwork/dist/OriAgent-1.0.5-arm64.dmg"
expect "checking the app before and inside its DMG" test "$(grep -c 'every program is signed' "$work/dmgs.out")" = 2
after_run "create-dmgs.sh arm64"

ORI_MACOS_SIGNING_IDENTITY="$cert_sha1" ORI_MACOS_SIGNING_P12_BASE64="$(head -c 3000 /dev/urandom | base64)" dmgs 1.0.6 >/dev/null 2>&1
expect "a damaged base64 certificate fails, with no DMG" test $? -ne 0 -a -z "$(ls "$dmgwork/dist"/OriAgent-1.0.6-* 2>/dev/null)"
after_run "create-dmgs.sh damaged certificate"

rm -rf "$dmgwork/dist/menubar_darwin_arm64_v1"
ORI_MACOS_SIGNING_IDENTITY="$cert_sha1" ORI_MACOS_SIGNING_P12_BASE64="$(base64 -i "$p12")" dmgs 1.0.7 >"$work/dmgs.out" 2>&1
expect_or_show "$work/dmgs.out" "Intel binaries alone cannot produce a release DMG" test $? -ne 0 -a -z "$(ls "$dmgwork/dist"/OriAgent-1.0.7-* 2>/dev/null)"
expect "and names the missing binary" grep -q "ori-menubar binary not found for architecture arm64" "$work/dmgs.out"
after_run "create-dmgs.sh one architecture"

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
