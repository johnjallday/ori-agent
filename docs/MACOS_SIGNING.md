# Signing the Mac app

Every Mac release of `OriAgent.app` is signed with one self-signed
certificate that never changes, so the privacy permissions a person gives Ori
(calendars, folders) survive an update. This page is for the maintainer: what
the certificate is, where it is stored, how to check a signed build, and what
losing it costs.

It is not Apple notarization. The certificate is Ori's own, not an Apple
Developer ID, so macOS still warns the first time the app is opened (see
[INSTALLATION_MACOS.md](INSTALLATION_MACOS.md)). Removing that warning needs a
Developer ID, which is a separate decision.

## Why one certificate

macOS ties a permission to the app's *designated requirement*, which comes from
its signature.

- **Ad hoc** (`codesign -s -`, what every build did before): the requirement is
  a hash of the code, `cdhash H"…"`. Each release has different code, so macOS
  sees a new app and asks for every permission again.
- **Signed with a certificate**: the requirement is
  `identifier "com.ori.ori-agent" and certificate leaf = H"<SHA-1>"`. It names
  the certificate, not the code, so every release signed with the same
  certificate is the same app to macOS.

Measured on macOS 26.3.1 on 2026-12-05: a calendar permission given to one
build carried over to a second build with different code, both signed with one
self-signed certificate, with no dialog. It held when the certificate was not
installed on the Mac at all. The certificate does not need to be trusted or
installed anywhere; it only has to be in the signature.

This holds for privacy permissions. It does not hold for the Keychain.

## The Keychain is not protected by signing

Ori keeps its keys in the login keychain through macOS's `security` tool, in
every build, signed or not. Any program the user runs can therefore print one
with `security find-generic-password -s <service> -a <account> -w`, and macOS
does not ask. The start log says so.

Tying the entries to Ori's certificate was tried and does not work. Measured on
2026-12-22:

- Besides the programs an entry trusts, a login keychain keeps a second list
  for it. For a certificate Apple did not issue, that list names the hash of
  the code, not the certificate.
- So an entry that a signed build made itself was refused to `security`, but
  also to a second build with different code and the same certificate. Every
  update would lock Ori out of its own keys.
- Adding the next build's hash takes the login password or a dialog.

A keychain file made outside `~/Library/Keychains` has no such list, so a check
that uses one there passes falsely. An Apple Developer ID is expected to change
the result, because macOS then knows the program by its team; that has not been
measured.

## Where it lives

| What | Where | Secret? |
|---|---|---|
| The certificate and its private key, as a password-protected `.p12`, base64 encoded | Secret `MACOS_SIGNING_P12_BASE64` in the `macos-signing` environment | Yes |
| The `.p12` password | Secret `MACOS_SIGNING_P12_PASSWORD` in the `macos-signing` environment | Yes |
| The certificate's SHA-1. **Setting it switches signing on** | Repository variable `MACOS_SIGNING_IDENTITY` | No |
| The backup of the first two | The maintainer's password manager (or an encrypted disk kept apart) | Yes |

Only the **Build macOS DMG** job of `.github/workflows/release.yml` reads the
secrets. It runs only for a pushed release tag, and it is the only job that
names the `macos-signing` environment, whose deployment rule admits only
`v*.*.*` tags. That rule is what keeps the secrets from any other run: a
pull-request run from a branch of this repository can read *repository*
secrets, even with workflow YAML it edited itself, but not the secrets of an
environment its ref may not deploy to. So store them in the environment, never
as repository secrets.

The certificate itself is public: every signed app carries it, and its SHA-1
is in every signed app's requirement.

## One-time setup

Run these on your Mac, not in an agent session.

1. Make the certificate into a private folder outside every git checkout:

   ```bash
   ./build/macos/make-signing-certificate.sh ~/ori-signing
   ```

   It writes `ori-macos-signing.p12`, `ori-macos-signing-password.txt` and
   `ori-macos-signing-certificate.pem`, and prints the SHA-1 and the commands
   below with the real paths. It never prints the key or the password, and it
   refuses to overwrite a certificate that is already there. It does not touch
   your keychains. It is valid for 20 years.
2. Create the `macos-signing` environment and let only release tags use it,
   either in **Settings › Environments › New environment** (name
   `macos-signing`; *Deployment branches and tags*: **Selected branches and
   tags**, add a **tag** rule `v*.*.*`; no required reviewer, or every release
   waits for one) or from the checkout:

   ```bash
   gh api -X PUT 'repos/{owner}/{repo}/environments/macos-signing' \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST 'repos/{owner}/{repo}/environments/macos-signing/deployment-branch-policies' \
     -f name='v*.*.*' -f type=tag
   ```

   Then store the two secrets there:

   ```bash
   base64 -i ~/ori-signing/ori-macos-signing.p12 | gh secret set MACOS_SIGNING_P12_BASE64 --env macos-signing
   gh secret set MACOS_SIGNING_P12_PASSWORD --env macos-signing < ~/ori-signing/ori-macos-signing-password.txt
   ```

3. Back up `ori-macos-signing.p12` and `ori-macos-signing-password.txt`
   together, somewhere private that is not only this Mac.
4. Switch signing on, last:

   ```bash
   gh variable set MACOS_SIGNING_IDENTITY --body <SHA-1 the script printed>
   ```

5. Delete `~/ori-signing` from the Mac once the backup is confirmed.
6. When the next two candidates are published, install one, give Ori a
   permission (for example a folder), install the other over it, and confirm
   macOS does not ask again.

Until step 4, releases are signed ad hoc as before. Each Mac build then prints
one warning line saying so, and if the secrets are stored without the variable
the build warns about that too.

## What a release does

With `MACOS_SIGNING_IDENTITY` set, the Build macOS DMG job:

1. Fails at once, with an error, if the variable is not a 40-character SHA-1
   or either secret is empty.
2. Decodes the `.p12` into a private temporary folder and imports it into a
   temporary keychain with its own random password. That keychain is put on
   the keychain search list for signing, because codesign looks for identities
   only there, and the key is marked usable by codesign without a dialog.
3. Signs every program inside the app (the folder picker app, the server, the
   calendar and contacts helpers, the menu bar program) and then the app, with the identity
   whose SHA-1 is the variable. A `.p12` holding another certificate fails here, as "no
   code-signing identity found".
4. Checks the signed app, then mounts the finished DMG and checks the copy
   inside it: `codesign --verify --deep --strict` passes, the app's requirement
   is exactly `identifier "com.ori.ori-agent" and certificate leaf =
   H"<SHA-1>"`, and every program inside names the same certificate and no code
   hash.
5. Takes the temporary keychain off the search list and deletes it as soon as
   signing ends, whether or not it worked, and deletes the decoded file.
6. Uploads the Apple Silicon DMG and its checksum only after it passes. A failed DMG is
   deleted, never uploaded, and the release stays a draft.

A last step that runs even when the job failed or was cancelled removes any
temporary keychain or decoded file still on the machine
(`build/macos/signing.sh cleanup`). The installer smoke test then checks the
signature again on the app copied from the draft DMG.

Without the variable, or in a fork, the job signs ad hoc and passes. The
macOS Build Check workflow, which runs on pull requests that change the Mac
build, never reads the stored values: it makes a throwaway certificate inside
the job and signs the Apple Silicon DMG with it, so the signing path is proven on a GitHub
machine before a tagged build depends on it.

## Check a signed build

On any Mac, for an installed app or one inside a mounted DMG:

```bash
codesign -d -r- /Applications/OriAgent.app
# designated => identifier "com.ori.ori-agent" and certificate leaf = H"<sha-1, lower case>"

codesign --verify --deep --strict --verbose=2 /Applications/OriAgent.app
# /Applications/OriAgent.app: valid on disk
# /Applications/OriAgent.app: satisfies its Designated Requirement
```

`cdhash H"…"` instead of `certificate leaf` means the build was signed ad hoc.
From a checkout, `./build/macos/signing.sh check /Applications/OriAgent.app
<SHA-1>` also checks every program inside. `spctl` still rejects the app; that
is the first-launch warning, and expected.

## Expiry, loss and leaks

**Expiry.** The certificate is valid for 20 years. A signature made while it
was valid keeps working after it expires (measured 2026-12-05 with a
certificate that expired a minute after signing: verification, the designated
requirement and a newly started process all still passed, with or without a
timestamp). But codesign will not sign with an expired certificate ("no
identity found"), so before it expires, releases need a new one, which costs
what a loss costs.

**Loss.** If the `.p12` or its password is lost, no release can be signed with
that certificate again. Make a new one (one-time setup again, with a new
folder) and update both secrets and the variable. Every user is then asked
once more for each permission Ori has, on the first update signed with the new
certificate, and it is stable again afterwards. Say so in that release's notes.

**Leak.** Anyone with the key can sign an app that macOS treats as Ori, which
would inherit the permissions people gave Ori. Expiry does not stop that.
Replace the certificate as for a loss, and delete the leaked secrets.

**Switching signing off.** Delete the variable
(`gh variable delete MACOS_SIGNING_IDENTITY`). Builds go back to ad hoc, with
a warning, and every user is asked again on the next update.

## Build a signed DMG locally

```bash
ORI_MACOS_SIGNING_P12=~/ori-signing/ori-macos-signing.p12 \
ORI_MACOS_SIGNING_P12_PASSWORD="$(cat ~/ori-signing/ori-macos-signing-password.txt)" \
  ./build/macos/create-dmg.sh <version> darwin arm64 dist
```

`ORI_MACOS_SIGNING_IDENTITY` (SHA-1 or exact name) picks or pins the identity;
without a `.p12` it signs with an identity already in your keychains, which
may show a dialog. A run killed outright can leave its temporary keychain on
the search list; `./build/macos/signing.sh cleanup` removes it.

## Tests

```bash
make test-macos-signing    # signing.test.sh, then keychain.test.sh; macOS only
```

`keychain.test.sh` repeats, with made-up values, who can read an entry and that
the second list names the code hash. It does not repeat the two other Keychain
statements above: what adding a hash takes, and how a keychain file made
elsewhere behaves. It makes a keychain file of its own in `~/Library/Keychains` and deletes it, and
`security` may show a dialog for up to two seconds.

`signing.test.sh` makes a throwaway certificate and signs a tiny app in every state: a
`.p12`, an identity by SHA-1 or name, a name that does not exist, a wrong
password, a damaged `.p12`, ad hoc, a key that waits for a dialog, and a rerun
over a killed run's keychain. After each it checks that the keychain search
list is what it was and that nothing is left behind. The macOS Build Check
workflow runs it.
