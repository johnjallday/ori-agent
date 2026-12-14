# Downloads mailroom

Use the feature worktree on a Mac with local Files enabled. In zsh run `source scripts/wt.sh` and `ORI_DEMO_NO_CODEX=1 wt demo 8931`. Use the printed sandbox as the home for every file below. Keep real downloads and credentials out of the demo.

## Review a new arrival

1. Open the demo at `http://localhost:8931`. Designate a workspace as Personal HQ. In a second workspace open **Files → Link a folder**. Link the sandbox’s `Downloads` and `Night Drive` directories on the same disk. Leave agent write access off.
2. On **Map**, press Enter on Downloads. Expect an empty desk. Escape returns focus to the same building. Add a disposable PDF directly to Downloads. Bring the browser back into focus and open **Downloads**. Review the PDF and choose **More → Keep here → Review changes → Confirm batch**. Its bytes stay put and the map shows no new files.
3. Put a test ZIP named `Night Drive - Vocals.zip` in Downloads. Return to the map. One new file appears. Open the mailroom, review the match and check the complete destination, including the file name. Cancel and verify the original is untouched.
4. Preview again. In another tab unlink Night Drive through Files. Confirm the old preview. It must refuse without moving anything. Relink the folder, cancel the stale preview and confirm a fresh one. Compare the bytes at the displayed destination. No ticket exists yet.
5. Choose **Review ticket**, check Personal HQ, edit the mixing instructions and press **Create ticket**. Inspect the ticket link in another tab. Expect one backlog ticket. In **History → Undo move**, restore the ZIP. Check the ticket still exists and Map, Inbox and Files now agree on one new file.
6. Review the ZIP again and create a ticket in the second workspace without moving it. Open **All files** to check the original.

## Preview and ask about two files

For the native-reader check, start a fresh `./scripts/demo-server.sh --native-picker 8931` instead of the desktop-suppressed demo. With a configured `with-keys` helper, use `with-keys make check-env` and `with-keys ./scripts/demo-server.sh --native-picker 8931` for the direct Claude API. Use a workspace with an explicitly configured API lead. Link the printed sandbox’s Downloads and Projects folders on the same disk. No agent file permissions are needed. Only use disposable text-bearing PDFs you are comfortable sharing.

1. Put `Willow v1.pdf` (Delivery: June 3) and `Willow v2.pdf` (Delivery: June 7) in Downloads. Open **Map → Downloads → Inbox** and expand the pair. Checkboxes select; filenames preview. Try left/right arrows, **Open in Preview**, then Escape. Check focus, scroll, filters and selection. Preview can change last-used metadata. Ask agent rechecks the file automatically; refresh the Inbox before reselecting for local comparison or a move.
2. Select both. **More → Compare contents** should show **Different contents**, entirely locally. Choose **Explain differences**. Check both filenames, lead, provider and question. Also try **Ask agent** after filtering one selection out. Both files and the hidden count must be shown. From a single preview, only that previewed file is included.
3. Type immediately, even while attachments are being checked. Send with **Allow agent to read these files** off. Expect an explanation that contents are unavailable. Check the box, ask again, verify both dates and read receipts, then ask “How many days later?” (four). **New conversation** must clear the history and grant. Replace a file before sending: expect refusal with your draft intact. Choose **Review updated files**; verify the current names, sizes and dates. Nothing should be sent automatically, and read access must be off again.
4. Back in the Inbox, select both and choose **Move to…**. Pick Projects for one and **Keep here** for the other. **Review changes → Confirm batch → Undo batch** must restore both original files and pending counts. The × only clears selection.

**Chat header:** the saved lead portrait, name, provider and model should match the workspace. Choose **Edit model** in a working conversation. The current model is selected when listed. Cancel or press Escape to keep the thread and consent. Saving a different model changes this workspace’s copy and starts a new conversation with the draft intact, no previous replies, and file reading off. Nothing is sent until you press Send.

**If Send is disabled:** a lead without a model uses **Settings → Default model** and shows **App default**. A saved Codex CLI or Claude Code CLI model is not replaced automatically: these providers cannot enforce the Inbox response limits. For a workspace copy, type a draft, choose **Configure** beside the lead’s name, pick a direct API or local model and **Save model**. This changes that workspace’s copy, not the library agent or the app default. Expect the draft to remain, the recipient to refresh and read permission to stay off. With no compatible provider, use **API Keys** or set up a local model, then **Check again**. With a shared profile, **Open workspace editor** opens the existing editor in another tab. No automatic sends. Run the browser command below with `-g 'Inbox model setup'` on a fresh demo to exercise this without sending a question.

Chat is limited to eight files and six questions per five-minute review. Expired selections are refreshed on entry if the versions match. Chat shares names, sizes, modification times, the question and this conversation. Opting in adds the document text for TXT, MD, CSV, DOCX or PDF (16 MiB per file, up to 256 PDF pages and 384 KiB of text shared per turn). Verify the final scene of a long, text-bearing PDF. Check the receipts for truncation and missing text; there is no OCR for scans. Try an installer, a large file and an unavailable provider: check the skipped or unavailable message and return to manual review. Read-only links must not gain batch actions. No persistent chat, tools, folder access or automatic filing. For the automated native journey, set the two browser variables below and run `ORI_INBOX_LIVE_MODEL=claude-haiku-4-5 node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'live Inbox chat' --workers=1`. In a separate fresh demo run the same command with `-g 'live long document'` for the 120-page PDF, expired selection and updated-file checks.

## Review a batch

1. In a fresh demo, link the sandbox’s Downloads, Projects and Records on the same disk. Add two text versions (`Proposal v1.txt`, `Proposal v2.txt`), two numbered photos, two PDFs with similar names and equal bytes, a pair with different bytes, audio and a disposable installer. Open **Map → Downloads**, or **Overview → Review inbox** in a staffed Downloads workspace. No model call or movement should occur.
2. Expand a group and preview one text file. Select exactly two originals and choose **More → Compare contents**. It checks bytes only on this Mac; expect identical, different, or inconclusive (unavailable, changed or over 32 MiB each). Similar names alone prove nothing. Filter to hide a selection; check the hidden count and that **All visible** does not add later arrivals.
3. Use **Move to…** for manual review. Alternatively, with a configured lead, choose **More → Suggest folders**. Expand **Approved destinations** and inspect the exact filenames and destinations before sending. Only names and file types go to the lead. Try Downloads, one other link, or explicitly select all eligible links. Limits: 200 files, 32 links, 200 destination labels, two levels deep. With no lead, the selection and manual controls must still work.
4. Edit a group, change an individual destination, and leave a proposed new folder unticked. That file and **Decide later** stay pending. Mark an installer **Move to Trash…**. **Review changes** must list every original, even filtered ones. Cancel and verify the original bytes. Confirm again and check actual outcomes. Replace a file or unlink a destination before confirming another batch: expect a named failure, no substitution, overwrite or copy.
5. Reload and use **History → Undo batch**. The Inbox retains the last eight batches separately from Files and Filing. Verified moves, Trash entries and Keep decisions return; changed files and occupied names are reported, never overwritten. Tickets are unaffected. Resolve everything with moves and Keep: **All caught up** requires a complete listing, and kept files are still in **All files**. A new arrival reopens the queue.

No automatic sorting, preference learning, permanent deletion, new monitoring or implicit access is part of this flow.

## Other checks

- Anchor a workspace to the sandbox Downloads. Home shows one building with a count. Click that count or focus the building and press M. A different directory named Downloads must remain an ordinary link. A missing link offers relinking.
- In a fresh demo with Downloads Manager, separately install Filing, allow Downloads, connect a receiver for documents and run a scan of two disposable PDFs. Review one in the inbox. Confirming sends only that PDF to the receiver’s top level. Reopening History offers Undo. Disconnect after previewing the second send and verify it stays in Downloads.
- Check a 390 px dark viewport and reduced motion. A new arrival stays legible without animation. Similar names only indicate possible copies. Try sorting by size and filtering by type. More than 500 entries should show a partial listing. Missing access keeps All files available.
- Opening or closing the inbox must never install Filing, grant access, start a scan, request model suggestions, extract archives or delete files. Music plugins are outside this flow.

## Browser regression checks

Use a **fresh** `wt demo` for each test (not just each spec). Set `ORI_MAILROOM_SANDBOX` to the exact printed sandbox and `PLAYWRIGHT_BASE_URL` to its localhost URL in a second terminal. The checks verify the running server’s isolated home and the worktree marker before creating fixtures.

```sh
node_modules/.bin/playwright test tests/downloads-living-workspace.spec.ts --workers=1
# Stop the demo, start another and update the sandbox variable.
node_modules/.bin/playwright test tests/downloads-mailroom-filing.spec.ts --workers=1
# New sandbox for each: 'select, filter', 'manual mixed', 'manual fallback'.
node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'manual mixed' --workers=1
```

For the 14-file acceptance test, run a **credential-free** server with `ANTHROPIC_BASE_URL=http://127.0.0.1:19849 ANTHROPIC_API_KEY=local-fixture ORI_DEMO_NO_CODEX=1 wt demo 8931`. Set the two browser variables above, then run `ORI_SUGGESTION_FIXTURE_PORT=19849 node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'approved fixture' --workers=1`. Only the lead response is deterministic: expect nine moves, five undecided; edit one destination and mark one undecided file for Trash. Verify nine moved, one trashed and four pending, reload, Undo twice and verify all bytes. For the separate live check, use a fresh demo started with `with-keys` and the direct Claude API, set `ORI_SUGGESTION_LIVE_MODEL` to a supported Claude API model and run the same spec with `-g 'live Claude'`. Never mix real credentials and the fixture endpoint. Inbox evidence goes to `tasks/evidence-inbox-preview-and-chat/`.

The Filing fixture sets a synthetic model in the disposable profile and needs no provider key. Screenshots go to `tasks/evidence-downloads-living-workspace/` in this checkout. Stop each demo with Ctrl-C.
