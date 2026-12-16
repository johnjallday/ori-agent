# Check supervised browser retrieval

This is an **offline, fictional reader**, not a way to connect a bank. Never
enter real credentials. Use a logged-in Apple Silicon Mac (deployment target
macOS 13, tested on 26.3.1), command line developer tools and a fresh disposable
workspace. No API keys, Accessibility, screen recording or browser permissions
are required. The source build needs `make reader` beside `bin/ori-agent`;
the Apple Silicon DMG builds the reader from source before signing.

## Try it as an owner

From this branch run `zsh scripts/demo-supervised-reader.zsh`. This builds the
interactive helper and runs `wt demo 8981` with the offline Bridge transport.
Open `http://127.0.0.1:8981`, complete setup and unlock a throwaway Vault. Use
only fictional data. Ctrl-C ends the sandbox; rebuild normally with `make build`
before using the server binary outside the demo.

1. Create **Personal Finance** with a manager. Choose four credit cards and
   monthly statement review, build and configure four distinct nicknames. In
   **Overview → Sources & privacy → Temporary browser**, or after asking
   “Teach a browser source”, choose one destination for Cedar Green. Asking
   only reveals the controls. No account is inferred or read.
2. Choose **Teach in temporary browser**. Use only the sample password and MFA
   shown in the Mac window. Observation is off. Open the statement. Choose
   **Enable selection**, then click Period, Balance, Minimum, Due date and
   Purchases. Clicking again removes a field. Check the selection before
   **Test selected fields**. The window closes. Review the private preview,
   discard once, then repeat and **Save procedure only**. No records should exist.
3. Reopen Overview. Ask “Update my browser source”, choose **Open for one read**,
   sign in again, open the statement, choose **Next month**, then **Authorize one
   read**. Decline the first preview. Repeat from a fresh sign-in and **Confirm
   browser import**. Still owed is 120.00; the page's payment claim does not
   count. Ask for a payment: Ori refuses. An observed purchase is unverified,
   not a posted charge. To check an overlapping corrected Bridge purchase, use
   the automated journey below, not a real grant.
4. In separate sessions try **Other account**, **Duplicate field**, **New layout**,
   **Expire login** and **Leave site** before reading. No partial import. To
   recover, choose **Reteach fields** and select the new layout before enabling
   selection. Pause/resume; revoke with a preview open. Saved records remain.
   Locking the Vault during sign-in closes the helper. Old reviews no longer work.
5. Create **Library loans → I only borrow** in a separate workspace. Teach all
   four loan fields, then **Save procedure and import**. In a new supervised read
   choose **Return Blue Atlas** before authorizing. Confirm: just that loan changes,
   two books remain. Setting `ORI_DISABLE_READER=1` before launch leaves manual
   entry, file review and connections available.

## Repeatable checks

`make reader-test` compiles both the real helper and a **separate test owner**.
The latter drives the fictional sign-in and native selection controls on real
WKWebView pages; it does not supply extraction results. It is never packaged.
Run `zsh scripts/demo-supervised-reader.zsh --test-owner` on a fresh sandbox.
With ports 8981 (demo) and 8940 (local design stub) otherwise free, run in a
second shell:

```sh
ORI_BROWSER_DEMO=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:8981 \
  npx playwright test tests/workspace-browser.spec.ts --project=chromium \
  --workers=1 --reporter=list --output=tasks/evidence-secure-supervised-browser-retrieval/desktop
```

Restart fresh and add `ORI_CAPABILITIES_MOBILE=1` with a different output folder
for the 390px dark layout. The double-tagged server sequences the test owner for
this spec only. Do not use it interactively. For the disabled check run the
interactive demo and [connection journey](workspace-source-connections.md) with
`ORI_DISABLE_READER=1` set in both shells. The tests require no live provider.

## Security boundary and limits

- Two `ori-sample:` origins and exact documents compiled into an Ori-owned
  process, served via `WKURLSchemeHandler`. No network transport, general address
  bar, external navigation, persistent profile or user-provided code. CSP blocks
  external resources and submissions. Only the initial login and the link to
  the expected main document are allowed. The simulated login lives entirely in
  the first document; no projection, content scripts or message bridge there.
- The native picker covers the page. Pointing returns a field identifier, not
  its value. A fixed isolated-world program checks page, identity, shape and
  visible leaves, and returns only approved columns after native permission.
  No reader click, input, submit, arbitrary script or DOM selector operation
  exists. The IPC request is only a site enum, layout and field names. No normal
  browser profile, debug port, model or general-purpose automation is involved.
- One result ends access. Close, parent loss, timeout (three minutes), Vault
  lock and workspace changes cancel the session. Pending data stays in the
  private document and server memory for a one-use review (five minutes), not
  in the saved instructions. Confirmation rechecks document, owner, workspace,
  procedure, destination, revision and unlock. Browser evidence cannot promote
  itself to issuer proof. Potential duplicates are omitted, not auto-linked.
- One supported site/account per eligible workspace, two recognized layouts,
  one purchase row or two loan rows. This checks the compiled sites, **not**
  arbitrary hostile websites, real authentication, an untrusted local OS or
  replacement of installed binaries. It assumes a trusted Ori installation and
  system WebKit. No real financial access, saved sessions, automatic reads,
  account actions, or general browsing. Real sites require a different security
  assessment, independent review and separate authorization.
