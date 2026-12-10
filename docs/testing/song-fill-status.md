# Song fill status after consent changes (#1031)

Use a disposable Music Production Base. **Switching song details off clears the
saved song values**; do not use a personal Base. No live REAPER session or audio
files are needed.

From this branch, start `with-keys ./scripts/base-learn-demo.sh PORT REAPER_SOURCE MUSIC_SOURCE`
with an unused port and clean release fixture sources (REAPER `v0.14.0`, Music
`v0.11.0`). The script builds Ori and stages its own sandbox, configures a Claude
API model, and prints `SANDBOX` and `BASE`. The folder has eight songs: seven
readable REAPER songs and one Logic Pro song the reader does not cover.

1. Open `BASE` → **Team and settings** → **Learn them** → **Allow**. Wait for
   “7 songs filled in · filled in by REAPER Assistant.”
2. Open **Library tools and saved activity**. Under **Song details**, turn the
   switch off. The values and fill line disappear. Turn it back on and choose
   **Allow**. Before asking for another fill, the line should say only
   “7 songs are not filled in yet.”
3. Open the Base’s **Map**. Its setup card should show seven waiting, without
   the old result or ranges. Dismiss the card: the lead should not report that
   fill. Open **Songs**: the columns are empty and **Learn them** is available.
4. Return to **Team and settings**. Press **Learn them**. Only this new request
   should earn fill credit. Switching on and visiting the pages do not start it.

To automate steps 1–4 on a **fresh** demo (before stepping through manually):

```sh
./scripts/e2e.sh --port "$PORT" --env "ORI_SONG_FILL_SANDBOX=$SANDBOX" tests/song-fill-consent.spec.ts
```

For the cancellation timing that a manual toggle cannot guarantee:

```sh
go test -short -race ./internal/projectlibrary -run '^TestFill_RevokedCallCannotBecomeCurrentOrSaveItsLateValues$'
```

This test holds a successful plugin response across off/on and checks both sides
of its release: one live job, no late values or stale credit, a retained canceled
receipt, and a separately requested fill under the new consent. The change does
not purge receipts, change consent wording, rescan files or update a plugin.
