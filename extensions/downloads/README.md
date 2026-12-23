# Downloads for Ori 1.1.0

Downloads for Ori is optional. It runs locally in Chrome 116 or newer and tells Ori on this Mac which download Chrome just finished. It isn't published in the Chrome Web Store. It is separate from Observe for Ori: its own ID, its own pairing and its own socket.

1. In Ori, link Downloads to a workspace if it isn't already. Open its Downloads mailroom → **When to help** → **Chrome** and press **Get Downloads for Ori**. Ori puts the extension in one folder in its own data, `downloads-for-ori-chrome-extension`, shows it in Finder and gives its path with **Copy**.
2. In Chrome, go to `chrome://extensions`, turn on **Developer mode** and drag that folder onto the page. If dragging doesn't load it, press **Load unpacked**, then ⌘⇧G, and paste the copied path.
3. Back in Ori, open in that Chrome at `localhost` or `127.0.0.1`, press **Connect Chrome**. Downloads for Ori's options open in a new tab with a one-time code filled in and Ori's port named. Press **Connect to Ori** there. Nothing pairs without that press.
4. In **When to help**, choose **When the browser finishes** and save. It appears only once Chrome is connected, and pairing from When to help, by Connect Chrome or by a code, never chooses it.
5. Finish a download in Chrome. A notice offers help with it, and its name appears in the Mailroom as the last download Chrome reported.

Quick setup on Home offers the same once it has added Downloads: **Connect Chrome to Downloads**, with the same folder and steps. Its button, **Connect Chrome and choose “When the browser finishes”**, also makes that choice when you press **Connect to Ori**, even if no page of Ori is open by then, so step 4 is done. Cancelling the pairing or letting it expire leaves the choice as it was. When to help changes it at any time.

The other way is a code you paste, from When to help. Where Ori can't see the extension it shows the steps for loading it and **Get pairing code** instead of Connect Chrome: the extension isn't loaded, it is still 1.0.0, or Ori is open in another browser. Press **Get pairing code**, open Downloads for Ori's options (click its toolbar button), paste the code and press **Connect to Ori**. Either way, keep the code private. It expires after five minutes and works once.

After Ori updates the folder, press reload on Downloads for Ori on Chrome's Extensions page. Until then Chrome keeps running the old version: a pasted code still pairs, but Connect Chrome doesn't show.

Chrome loads the extension from that folder each time it starts, so Ori never removes or moves it. When Ori starts carrying a newer Downloads for Ori, it replaces the whole folder with its own copy, in the same place; a file of yours inside the folder goes with the old copy. A folder with the same or a newer version is left alone. Pressing the button again shows the same folder and repairs it if a file is missing or changed.

## What it sends

Chrome asks only for its `downloads` and `storage` permissions. For each finished download in a normal window, the extension opens one short connection to Ori on `127.0.0.1`. Both sides prove they hold the pairing key, and Ori answers whether it wants the file. Only after Ori's signed yes does the extension send where the file was saved. It never sends web addresses, referrers, page titles or file contents, and it never reports private (incognito) windows.

Ori answers yes only while **When the browser finishes** is the choice in **When to help**; with any other choice it says no before the extension names a file. Ori accepts a location only for a file that is loose in the Downloads folder it was paired with, the way the Downloads inbox would list it: not in a subfolder, not a link, not still downloading, not a folder of the same name somewhere else. Ori keeps only the last accepted name, in memory, and shows no path or history. An accepted file can bring up the usual Downloads notice once; a file already offered, dismissed or reviewed doesn't. A report doesn't let Ori read, move or send the file or make a ticket, doesn't start a model and doesn't change when Ori helps with new downloads.

If Ori isn't running, refuses or the connection breaks, that download isn't reported: nothing is queued, retried or looked up later in Chrome's history.

Since 1.1.0, a page served from this Mac (`localhost` or `127.0.0.1`, on any port) can tell that the extension is there and open its options, with a code of its own if it has one. That is why the options name the port that asks and wait for your press, and why they don't work inside a frame. Chrome's own history keeps the address that was opened, with its code; the code is useless once used, cancelled or five minutes old. Nothing else changed: no page can send the extension a message, and it reads and sends what it did before.

## Disconnecting

**Disconnect** in the Mailroom forgets the key in Ori and ends any connection under way. Chrome's copy then no longer works. **Disconnect** in the extension's options removes its copy and asks Ori to forget the key too; if Ori isn't running, disconnect in the Mailroom as well. Pairing again replaces the key. A pairing lives in Ori's private data beside the Downloads help choice, never in a workspace folder, and in Chrome's local extension storage, never in synced data. Resetting Downloads help in Ori forgets it.

## Working on the extension

To try a change without building Ori, run `node extensions/downloads/build.mjs` and use **Load unpacked** on the printed folder (`bin/downloads-1.1.0`). The files it copies are the ones Ori carries (`carried.go`); a test fails when the two lists differ. A change that ships needs a higher `version` in `manifest.json`, or folders already on a Mac stay as they are.

Run the extension's checks with `node --test extensions/downloads/*.test.mjs`, Ori's pairing, report, revocation and notice tests with `go test -short ./internal/workspace -run 'TestDownloadsChrome|TestBrowserHelp'`, and the folder's with `go test ./extensions/downloads ./internal/chromefolder`. `tests/downloads-chrome-connect.spec.ts` drives the real extension from the folder Ori wrote, and `tests/quick-setup-chrome.spec.ts` does it from Quick setup's card, with a real download; no gate runs either.
