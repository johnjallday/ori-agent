#!/bin/bash
# Makes the self-signed certificate that signs every Ori Mac release.
#
#   build/macos/make-signing-certificate.sh <output-folder>
#
# The owner runs this once, on a Mac, into a private folder outside any git
# checkout. It writes the certificate and its private key, protected by a new
# random password, and prints what to store in GitHub and what to back up.
# docs/MACOS_SIGNING.md explains why the certificate must never change.
#
# It never prints the key or the password, never overwrites a certificate, and
# never touches a keychain, the keychain search list or any trust setting.
#
# Agents run it only into a throwaway folder, to test it. The certificate that
# signs releases is made by the owner.
set -euo pipefail

NAME="Ori Agent Release Signing"
# A signature outlives its certificate (docs/MACOS_SIGNING.md), but codesign
# will not sign with an expired one, and a new certificate makes every user
# grant each macOS permission again. So the certificate lasts as long as is
# safe: 20 years ends before 2050, after which dates use another encoding.
VALIDITY_DAYS=7305
# Apple's LibreSSL, not a Homebrew OpenSSL that may come first on the PATH:
# OpenSSL 3 and later write PKCS#12 files that `security import` refuses.
OPENSSL=/usr/bin/openssl

P12_FILE="ori-macos-signing.p12"
PASSWORD_FILE="ori-macos-signing-password.txt"
CERT_FILE="ori-macos-signing-certificate.pem"

fail() {
    echo "make-signing-certificate: $*" >&2
    exit 1
}

if [ $# -ne 1 ] || [ -z "$1" ]; then
    echo "Usage: $0 <output-folder>" >&2
    echo "Writes $P12_FILE, $PASSWORD_FILE and $CERT_FILE into that folder." >&2
    exit 2
fi
out="$1"

[ "$(uname -s)" = "Darwin" ] || fail "run this on a Mac: it makes a macOS code-signing certificate"
[ -x "$OPENSSL" ] || fail "$OPENSSL is missing"

# Inside a git checkout a later `git add -A` could commit the key. Look for a
# .git entry up the tree first, so a git that cannot answer (the Command Line
# Tools stub, "dubious ownership", a ceiling) still refuses; then ask git.
inside_git_checkout() {
    local dir
    dir="$(cd "$1" && pwd -P)" || return 0
    while :; do
        [ -e "$dir/.git" ] && return 0
        [ "$dir" = "/" ] && break
        dir="$(dirname "$dir")"
    done
    command -v git >/dev/null 2>&1 || return 1
    env -u GIT_DIR -u GIT_WORK_TREE -u GIT_CEILING_DIRECTORIES git -C "$1" rev-parse --git-dir >/dev/null 2>&1
}

if [ -e "$out" ] && [ ! -d "$out" ]; then
    fail "$out exists and is not a folder"
fi
if [ ! -d "$out" ]; then
    parent="$(dirname "$out")"
    [ -d "$parent" ] || fail "$parent does not exist; make it first, or name another folder"
    if inside_git_checkout "$parent"; then
        fail "$out is inside a git checkout; name a private folder outside every repository"
    fi
    mkdir -m 700 "$out"
fi
out="$(cd "$out" && pwd -P)"
if inside_git_checkout "$out"; then
    fail "$out is inside a git checkout; name a private folder outside every repository"
fi

for f in "$P12_FILE" "$PASSWORD_FILE" "$CERT_FILE"; do
    if [ -e "$out/$f" ]; then
        fail "$out/$f already exists. A certificate is never replaced: a new one resets every user's macOS permissions. Name an empty folder."
    fi
done

umask 077
key="$out/.ori-macos-signing-key.pem"
config="$out/.ori-macos-signing-openssl.cnf"
finished=0
cleanup() {
    rm -f "$key" "$config"
    if [ "$finished" -ne 1 ]; then
        # Half-made output is worse than none: the next run refuses to overwrite it.
        rm -f "$out/$P12_FILE" "$out/$PASSWORD_FILE" "$out/$CERT_FILE"
    fi
}
trap cleanup EXIT

cat >"$config" <<CNF
[ req ]
distinguished_name = dn
x509_extensions = v3
prompt = no

[ dn ]
CN = $NAME

[ v3 ]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
CNF

"$OPENSSL" req -x509 -newkey rsa:3072 -sha256 -nodes -days "$VALIDITY_DAYS" \
    -config "$config" -keyout "$key" -out "$out/$CERT_FILE" 2>/dev/null ||
    fail "openssl could not make the certificate"

# The password goes straight to its file; it is never in an argument or on screen.
password="$("$OPENSSL" rand -base64 48 | tr -d '/+=\n' | cut -c1-40)"
[ "${#password}" -ge 32 ] || fail "could not make a password"
printf '%s' "$password" >"$out/$PASSWORD_FILE"
unset password

# Spell out the algorithms `security import` accepts on every supported macOS,
# whichever openssl defaults apply.
"$OPENSSL" pkcs12 -export -inkey "$key" -in "$out/$CERT_FILE" -name "$NAME" \
    -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1 \
    -passout "file:$out/$PASSWORD_FILE" -out "$out/$P12_FILE" 2>/dev/null ||
    fail "openssl could not write $P12_FILE"

# Prove the file opens with its password and holds this certificate.
p12_cert_sha1="$("$OPENSSL" pkcs12 -in "$out/$P12_FILE" -passin "file:$out/$PASSWORD_FILE" -nokeys 2>/dev/null |
    "$OPENSSL" x509 -noout -fingerprint -sha1 2>/dev/null | sed 's/.*=//; s/://g' || true)"
sha1="$("$OPENSSL" x509 -in "$out/$CERT_FILE" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"
[ -n "$sha1" ] && [ "$p12_cert_sha1" = "$sha1" ] || fail "$P12_FILE does not hold the new certificate"
rm -f "$key"
chmod 600 "$out/$P12_FILE" "$out/$PASSWORD_FILE" "$out/$CERT_FILE"
not_after="$("$OPENSSL" x509 -in "$out/$CERT_FILE" -noout -enddate | sed 's/^notAfter=//')"
finished=1

cat <<DONE
Made the Ori Mac release signing certificate in $out

  Name:         $NAME
  SHA-1:        $sha1
  Valid until:  $not_after

1. Store it in GitHub, from this Mac, in the macos-signing environment that
   only release tags may use (Settings > Environments > macos-signing >
   Deployment branches and tags: Selected, tag rule v*.*.*; the commands are
   in docs/MACOS_SIGNING.md), never as repository secrets:

   base64 -i "$out/$P12_FILE" | gh secret set MACOS_SIGNING_P12_BASE64 --env macos-signing
   gh secret set MACOS_SIGNING_P12_PASSWORD --env macos-signing < "$out/$PASSWORD_FILE"

2. Back up these two files together, somewhere private that is not only this
   Mac (a password manager, or an encrypted disk kept apart):

   $out/$P12_FILE
   $out/$PASSWORD_FILE

   If they are lost, the next release needs a new certificate, and every user
   is asked once more for each macOS permission Ori has.

3. Switch signing on last, when both secrets are stored:

   gh variable set MACOS_SIGNING_IDENTITY --body $sha1

   From then on a release that cannot be signed with this certificate stops.

Never commit these files. Only the .pem is public: every signed app carries
that certificate. docs/MACOS_SIGNING.md has the rest.
DONE
