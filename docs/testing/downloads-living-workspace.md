# Downloads mailroom

Use the feature worktree on a Mac with local Files enabled. In zsh run `source scripts/wt.sh` and `ORI_DEMO_NO_CODEX=1 wt demo 8931`. Use the printed sandbox as the home for every file below. Keep real downloads and credentials out of the demo.

## Review a new arrival

1. Open the demo at `http://localhost:8931`. Designate a workspace as Personal HQ. In a second workspace open **Files → Link a folder**. Link the sandbox’s `Downloads` and `Night Drive` directories on the same disk. Leave agent write access off.
2. On **Map**, press Enter on Downloads. Expect an empty desk. Escape returns focus to the same building. Add a disposable PDF directly to Downloads. Bring the browser back into focus and open **Downloads → Open inbox**. Review the PDF and choose **Leave in Downloads**. Its bytes stay put and the map shows no new files.
3. Put a test ZIP named `Night Drive - Vocals.zip` in Downloads. Return to the map. One new file appears. Open the mailroom, review the match and check the complete destination, including the file name. Cancel and verify the original is untouched.
4. Preview again. In another tab unlink Night Drive through Files. Confirm the old preview. It must refuse without moving anything. Relink the folder, cancel the stale preview and confirm a fresh one. Compare the bytes at the displayed destination. No ticket exists yet.
5. Choose **Review ticket**, check Personal HQ, edit the mixing instructions and press **Create ticket**. Inspect the ticket link in another tab. Expect one backlog ticket. In **History → Undo move**, restore the ZIP. Check the ticket still exists and Map, Inbox and Files now agree on one new file.
6. Review the ZIP again and create a ticket in the second workspace without moving it. Open **All files** to check the original.

## Other checks

- Anchor a workspace to the sandbox Downloads. Home shows one building with a count. Click that count or focus the building and press M. A different directory named Downloads must remain an ordinary link. A missing link offers relinking.
- In a fresh demo with Downloads Manager, separately install Filing, allow Downloads, connect a receiver for documents and run a scan of two disposable PDFs. Review one in the inbox. Confirming sends only that PDF to the receiver’s top level. Reopening History offers Undo. Disconnect after previewing the second send and verify it stays in Downloads.
- Check a 390 px dark viewport and reduced motion. A new arrival stays legible without animation. Similar names only indicate possible copies. A file of at least 100 MiB can appear in Large files. More than 500 entries should show a partial listing. Missing access keeps All files available.
- Opening or closing the inbox must never install Filing, grant access, start a scan, request model suggestions, extract archives or delete files. Music plugins are outside this flow.

## Browser regression checks

Use a **fresh** `wt demo` for each spec. Set `ORI_MAILROOM_SANDBOX` to the exact printed sandbox and `PLAYWRIGHT_BASE_URL` to its localhost URL in a second terminal. Both checks verify the running server’s isolated home and the worktree marker before creating fixtures.

```sh
node_modules/.bin/playwright test tests/downloads-living-workspace.spec.ts --workers=1
# Stop the demo, start another and update the sandbox variable.
node_modules/.bin/playwright test tests/downloads-mailroom-filing.spec.ts --workers=1
```

If macOS refuses Chromium’s Mach rendezvous, set `ORI_TEST_SINGLE_PROCESS=1` for these tests and `make ci-local`. This launches a fresh Chromium process per test, including each isolated README scene. It keeps the normal viewport, assertions and repeat capture checks. The Filing fixture sets a synthetic model in the disposable profile and needs no provider key. Screenshots go to `tasks/evidence-downloads-living-workspace/` in this checkout. Stop each demo with Ctrl-C.
