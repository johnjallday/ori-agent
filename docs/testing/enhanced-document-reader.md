# Local PDF reading on macOS

Use a Mac with Korean and English Vision recognition, a cgo build, and only disposable files. In zsh, `source scripts/wt.sh`. For a signed-in Codex lead use `wt demo 8931`. For a direct Claude API lead, load the `with-keys` helper, run `with-keys make check-env`, then `ORI_DEMO_NO_CODEX=1 with-keys zsh -c 'source scripts/wt.sh && wt demo 8931'`. Use a fresh demo per check. The provider receives approved text and may charge for chat; PDFKit and Vision run locally.

## Inbox

1. In the **printed sandbox**, create `Downloads` and run `swift tests/helpers/reader-fixtures.swift "$sandbox/Downloads"` from this worktree with `sandbox` set to the printed path. Never use your real Downloads. Open the demo, configure a workspace lead with the selected provider and use **Files → Link a folder** for that sandbox folder. Agent file permissions are not needed.
2. **Map → Downloads → Inbox**: select `Voyage.pdf` and **Ask agent**. Verify the recipient, local OCR notice and unchecked reading permission. Ask for a summary and the codes on page 3 and in the final scene. Neither code should be available.
3. Check **Allow agent to read these files** and send the same question. Look for two friends waiting in Busan, the key in a blue umbrella and `BLUE LANTERN 481` on scanned page 3, then `SILVER COVE 936` on page 120. Expect 119 native pages and 1 OCR page (3). At 390 px in dark mode ask where the ferry ends up. Expect Silver Cove and no horizontal scrolling.
4. **New conversation** clears history and permission. Check reading, type a draft and replace `Voyage.pdf` before **Send**. Expect refusal and the draft, not a retry. Reviewing the replacement must leave reading off.
5. Separately try `Locked.pdf` with reading enabled: local refusal, no model send, checkbox and draft retained. With `Scans.pdf`, watch local page progress. At most eight of twelve pages get OCR; a deadline can stop it sooner. Expect a partial receipt. Inbox limits: 16 MiB per file, 256 pages per PDF, 384 KiB text per turn. Check recognition against the original.

For automated runs on fresh demos **before manual setup**, set `ORI_MAILROOM_SANDBOX` to the printed sandbox and `PLAYWRIGHT_BASE_URL` to the demo URL. Set exactly one of `ORI_READER_CLAUDE_MODEL=claude-haiku-4-5` or `ORI_READER_CODEX_MODEL=gpt-6.3-astra` to an available model and run `node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'enhanced PDF reader' --workers=1`.

## Documents Library

Use a separate split-profile demo (`ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo 8931`) and a staffed Documents workspace anchored to its `home/Documents`. Put a fresh `Voyage.pdf` there. **Map → Documents Library → Folder access → Review Documents filename access → Allow filenames** should not enable content search.

1. Expand the folder and **Approve local indexing**. Search `파란 우산`. Expect one result on page 3 labeled OCR. Only the first 64 pages are in scope here; `SILVER COVE` must not match. Library limits are 8 MiB and 128 KiB of text per file. No AI call is required.
2. **Apply and check again** explicitly refreshes the index. Repeat the search, then **Remove content access**. The phrase must disappear; filename access is independent.

Automated isolated check: `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --sandbox-env ORI_LIBRARY_SANDBOX --env ORI_LIBRARY_PDF_TEST=1 tests/documents-library.spec.ts -- --workers=1`.

No cloud OCR, page-image uploads, handwriting or complex table reconstruction, automatic reindexing or persistent Inbox index. Standalone Library images retain optional English OCR.
