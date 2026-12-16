# Check workspace source connections offline

Use a **fresh disposable demo** for every run. No keys, paid model, real
institution, browser sign-in or Bridge subscription needed. The normal server
can contact Bridge. The `sourcefixture` build replaces its Bridge transport
entirely; do not ship that build or use it with real data.

In this worktree, with ports 8981 and 8940 free, run in zsh:

```zsh
source scripts/wt.sh
GOFLAGS=-tags=sourcefixture ORI_DEMO_NO_CODEX=1 \
  LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1 LM_STUDIO_MODEL=ori-discovery-test \
  wt demo 8981
```

In another terminal in the same worktree:

```sh
ORI_SOURCE_DEMO=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:8981 \
  npx playwright test tests/workspace-connections.spec.ts --project=chromium \
  --workers=1 --reporter=list --headed --output=tasks/evidence-workspace-source-connections/desktop
```

The test starts a local scripted design endpoint, creates the owner, unlocks a
throwaway Vault and drives the actual UI. Use Playwright's `--debug` to step
through it. Stop the server with Ctrl-C. To repeat in narrow dark mode, restart
with a fresh demo, add `ORI_CAPABILITIES_MOBILE=1` to the test command and
choose a different output folder. Rebuild normally afterwards.

## What to inspect

1. In **Personal Finance → Overview → Sources & privacy → Manage connections**,
   verify **Fictional Bridge · offline demo** before proceeding. Only the owner
   with an unlocked Vault can use this private frame. Check the cost, sharing,
   coverage and revocation notice. Use only the fictional input in the spec.
2. No automatic matches. Map Cedar, Alder, Aspen and Birch to four different
   local cards, omit the fifth account and check EUR is unavailable. Cancel
   once, then repeat and connect. Ordinary chat must not accept the setup grant.
3. Ask **Update my accounts**, then **Refresh selected accounts**. Decline the
   first preview: no purchases. On the next read, select only Cedar Books,
   specify its statement month, review and import. Correct the merchant. Verify
   that posting, replay and matching the overlapping CSV leave one corrected
   purchase. The changing current balance must not change the statement,
   establish full coverage or prove payment.
4. Ask **When was this last refreshed?** and **Which accounts need attention?**
   The fifth refresh makes one institution unavailable. Three results remain
   usable. The next two reads simulate a quota and interruption; prior success
   times remain. The eighth succeeds, then the ninth rejects the shared grant.
   No previous preview should remain usable. Reconnect only with new setup.
5. Disconnect locally. Purchases remain; cancelling a separate removal leaves
   them intact. A payment request is refused. Check manual entry, file replay,
   a credential-free blueprint and a Library loans CSV import without Bridge.
   Lock the Vault during a new confirmation: the frame closes and a new update
   request stays out of chat.

The fixture proves neither live protocol compatibility nor institution coverage.
Ori requests up to 90 days, presents at most 750 rows, and accepts up to 250
purchases per review. Credits and payment-like entries are display-only. Reads
are never scheduled. Disable unwanted grants at Bridge itself; disconnecting in
Ori cannot revoke them. No account actions or authenticated browser retrieval
are part of this feature.
