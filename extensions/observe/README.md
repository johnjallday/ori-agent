# Observe for Ori 1.0.0

Observe is optional. It runs locally in Chrome 116 or newer. It isn't published in the Chrome Web Store.

1. From Ori source, run `node extensions/observe/build.mjs`. In Chrome → Extensions, enable **Developer mode** and **Load unpacked** the printed folder (`bin/observe-1.0.0`). Keep that folder in place. This build is independent of the Ori server.
2. Open Observe for Ori's options. Chrome initially grants only storage and idle access. Choose one or both optional sites. Chrome grants site access, but Observe uses only these public documentation paths:
   - `developer.mozilla.org` — English Web docs for CSS and JavaScript.
   - `docs.python.org` — Python 3 library, tutorial and language reference.
3. In Ori, select and unlock a password-protected Personal Vault. From Personal HQ's Memory station or **Privacy & Controls**, open **Set up Observe**. Choose the matching categories and **Get pairing code**. Paste it into the extension options on this computer and connect. Keep the code private. It expires after five minutes and works once.
4. Open a new documentation page. Give it at least 12 focused, active seconds. A topic gets one encrypted mark per local day. Come back on a different day within the week to see a reflection. **Remember this** opens an editable sentence. **Save to Global memory** shares only that sentence with ordinary assistant memory, even when the Vault is locked. Cancel shares nothing.

## Privacy and recovery

No page contents, titles, incognito tabs, history lookups or AI. The worker checks a current address in memory and discards it. Query strings and fragments are excluded. Chrome's own history settings are unchanged. Observe stores only its pairing key and local port in extension storage. There is no always-on connection: a single visit uses a short loopback socket with mutual challenge authentication. The only evidence sent is a keyed proof for one of four topics. The extension cannot read the Vault or use Ori's control API.

**Pause**, locking the Vault and removing site access stop new marks. There's no catch-up. **Resume** doesn't grant site access. **Disconnect** revokes the pairing in Ori. While Chrome still has the local key and site permission, a focus or navigation event on a supported site can still trigger a loopback authorization attempt. No topic is classified or sent without Ori authorizing the category. Use **Forget connection** in Chrome to remove its local copy and stop attempts, or remove the site permission.

**Clear private activity** erases Observe days and reflections, not Global memory. Days expire after 90 local dates, pruned on access; Ori doesn't unlock a Vault to run cleanup. Observe activity and pairing are local to this Vault, not part of a portable Vault export.

If nothing appears, check the Vault, pause state, categories, site permissions and focused page. After changing ports, profiles or Personal Vaults, pair again. Use a new code for an expired or interrupted pairing. The extension and Ori must both speak protocol v1. No URLs, codes, local keys or private activity are needed in bug reports.

Run classifier, manifest and worker checks with `node --test extensions/observe/*.test.mjs` and the handshake, consent and review tests with `go test -short ./internal/observe`. For onboarding, deferral and lock recovery, start a fresh isolated `wt demo 8931` and run `ORI_OBSERVE_DEMO=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:8931 npx playwright test tests/browser-observe.spec.ts --project=chromium`. This creates a disposable HQ and Vault; it doesn't install Chrome permissions.
