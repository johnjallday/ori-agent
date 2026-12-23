# Downloads mailroom

Use the feature worktree on a Mac with local Files enabled. In zsh run `source scripts/wt.sh` and `ORI_DEMO_NO_CODEX=1 wt demo 8931`. Use the printed sandbox as the home for every file below. Keep real downloads and credentials out of the demo.

## Help when a download finishes

macOS only. While Ori is open, the server watches the Downloads folder itself, never its subfolders, and lists names, sizes and dates. It opens, reads and moves nothing, and asks no model. A file counts as finished 30 seconds after its name, size and dates stop changing; `.crdownload`, `.part`, `.download` and similar temporary files never count.

1. Anchor a workspace to the sandbox's `Downloads` with a few files already in it. No notice appears for those. Copy in two files close together. After about 30 seconds **one** notice sits under the navigation bar on whichever page is open, with the workspace lead's name and portrait, and stays until it is answered. A third file joins it instead of raising another.
2. Open the notice. One file opens its card; several open a choice. Close the room: the notice is still there. Press × or **Leave all in Downloads**: it is gone in every tab, the files stay on disk and still count as new in the Inbox, and the same files never raise it again, also after a restart or a rename. Moving a file away or keeping it takes it out; Undo does not bring the notice back.
3. The card is the same from the notice and from the Inbox: preview, a box for a request, **Draft an email**, **Summarize**, **Organize**, **Create ticket** and **More** (see [Ask about one file](#ask-about-one-file)). Change, rename, replace or move the file on disk before opening it: the card says so, and offers no action for a file that has gone.
4. **When to help**, in the room's footer, is one choice per folder: **As new files arrive**, **When I return to Ori** (one summary after leaving the window) or **Only when I ask**. A link starts on arrivals. A Downloads that Quick setup made starts on **Only when I ask**, where nothing lists the folder until it is opened and Home's sign reads **Open to check**. Below the choices, **Chrome** → **Get Downloads for Ori** puts the extension in one folder in Ori's data (in the demo, the sandbox itself) and shows its path with **Copy**; a demo opens no Finder, and the words say so. Load that folder in Chrome by the steps beside the button. With Ori open in that Chrome, press **Connect Chrome**, then **Connect to Ori** in the tab that opens; where Ori can't see the extension, pair it with a code instead (`extensions/downloads/README.md`). Once Chrome is connected, a fourth choice appears: **When the browser finishes**. Pairing from here never makes that choice; connecting from Quick setup's card (**Connect Chrome to Downloads**) does, and its button says so. With it chosen, nothing watches or lists Downloads; only a download Chrome reports finishing brings up the same notice, marked **Browser download**, a couple of seconds later, with files that finish together in one notice. A file copied in by hand, one Chrome cancelled, a report of a file already offered, dismissed or reviewed, or one gone before its notice adds nothing. Disconnecting Chrome, or losing access to Downloads, pauses this choice: When to help and the Inbox say why, and nothing watches instead. In the other three choices Ori turns Chrome's reports away before it names a file.
5. Remove the workspace's agent. The notice says **Ori · Downloads**, the desk shows a parcel, and the card keeps every file action with **No Downloads agent assigned** set apart. **Hire an agent** returns to the same card. It starts no first look and gives no access to files.
6. With Downloads linked to several workspaces there is still one notice: from the workspace anchored to it, otherwise from the one that linked it first. Unlinking every one of them ends it.

`tests/downloads-arrivals.spec.ts` covers this with real 30-second waits. Use a fresh sandbox for each test, as below.

## Ask about one file

Use a workspace whose lead has a model, a second linked folder on the same disk and a synthetic, text-bearing `Northstar-Invoice-1042.pdf` ($1,260, due December 31, 2026). Drafting needs no mailbox; sending one is in [Review and send the email](#review-and-send-the-email). Ori sorts what is typed by itself, by the verbs the request begins with; what fits no button is asked as a question. Nothing leaves the Mac before **Allow once** or **Draft without reading**.

1. Open the invoice's card and type "Read this invoice and email Sarah for payment approval." The next step names the file, the agent and the model, quotes the request and says what would be shared. **Cancel** and Escape return to the card with the request still typed.
2. **Draft without reading** sends the request and the file's name, size and date. The draft says the file was not read, and **To** is empty: only one address typed in the request fills it. Go back and ask again with **Allow once**: the draft has the amount and the due date and shows what was read. Edit it, then try Back, Escape and **All files**: each asks first. **Copy draft** takes it as edited.
3. **Summarize** asks again: one permission is for one request. From the summary, **Draft an email** uses the text on screen without another read, and **Create ticket** puts it in Details to edit. Going back and drafting a second time asks first, and so does another agent or model.
4. Replace the PDF while the step is open, then reassign the agent while it is open. Each time nothing is sent, the request is still there and the step says what changed. The same holds after five minutes. Cancel midway or let the model fail: nothing is sent again by itself.
5. Try a ZIP and a file over 16 MiB (said before asking), a file with no readable text (said after **Allow once**; nothing is sent) and a PDF of more than 256 pages (a partial read). An email draft offers **Draft without reading** for each of the first three and never switches to it by itself.
6. Remove the agent's model and the app default. **Organize** and **Create ticket**, pressed or typed, still open their reviews with nothing chosen in them, and choosing a model in place keeps the request. With no agent, or with a read-only Downloads, the box and the agent's buttons are absent.

`tests/downloads-file-actions.spec.ts` covers this against a model server that the test itself answers for, so it can tell that nothing was sent. Each test needs its own sandbox, which one command gives it:

```sh
LM_STUDIO_BASE_URL=http://127.0.0.1:19851/v1 ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX \
  --env ORI_FILE_ACTIONS_MODEL_PORT=19851 tests/downloads-file-actions.spec.ts -- -g 'an email draft'
# Real turns for the invoice's details:
with-keys ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX \
  --env ORI_FILE_ACTIONS_LIVE_MODEL=claude-haiku-5-5 tests/downloads-file-actions.spec.ts -- -g 'live'
```

## Review and send the email

A draft is sent only from its review, with one press on **Send**, through the Gmail account of the Personal HQ: never by an agent, a tool or a typed request. To try it without Google, give Ori a stand-in for Gmail on this Mac: `ORI_GMAIL_ENDPOINT=http://127.0.0.1:<port>/` points every Gmail request there. Ori takes it only from its own environment and only with a loopback IP address (not `localhost`), and logs a warning at startup while it is set. `tests/helpers/gmail-standin.ts` is such a stand-in; it keeps each message it is sent and answers as the test says. The account is synthetic: a vault email account with any access token, linked to HQ, plus `<data dir>/connections/google.json` recording which permissions were granted.

1. On the draft, **From** names HQ's account. Type an address, change a sentence and **Review email**: From, To, Subject and the message show as they will go out, with "No attachment". **Edit draft** goes back with everything kept.
2. Tick **Attach original** (off for every new draft) and review again: the file and its Preview are in the review. A file over Gmail's 25 MB says so on the draft, before any review.
3. Press **Send** twice quickly: one message, and a receipt naming the file that is still in Downloads. A replay of the same review, also from a second tab, sends nothing.
4. With the review open, replace or edit the file, reassign the agent or link another account to HQ: nothing is sent, the draft says what changed and keeps every word. A review lasts as long as the listing it came from (five minutes) and does not survive a restart.
5. Let the stand-in refuse (a 4xx): **Email not sent**. Let it take the message and drop the connection: **Email may have been sent**, with Gmail's Sent folder to look in. Neither is sent again by itself; **Review again** starts a new review. Reload the page while it sends: the Inbox then says how it ended.
6. Without HQ, a mailbox, Gmail's send permission, an unlocked vault or a Google connection, the draft says why in one sentence and links to the place that fixes it, in a new tab. **Copy draft** still works, and the same draft looks again when you come back.

```sh
LM_STUDIO_BASE_URL=http://127.0.0.1:19861/v1 ORI_GMAIL_ENDPOINT=http://127.0.0.1:19862/ \
  ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX \
  --env ORI_EMAIL_REVIEW_MODEL_PORT=19861 --env ORI_EMAIL_REVIEW_GMAIL_PORT=19862 \
  tests/downloads-email-review.spec.ts -- -g 'goes out once'
```

A real send through Google is not part of any test: do it by hand, to an address of your own, after connecting Gmail with **Enable sending** under Settings → Google Account.

## Offer a sent step again

After an email about a download is sent, its receipt asks whether the Downloads agent should offer the same step for similar downloads. Ori keeps only that step, the address Gmail accepted, the file's type and the words its name starts with, compared as Suggest folders compares names. It never keeps the name, the subject, the message, a summary, the attachment or where the file came from. The suggestion lives in Ori's own record beside **When to help**, never in the workspace folder, the agent's folder or the browser. It belongs to this workspace's Downloads and the agent assigned there. Every read, attachment and send is still asked for each time, and nothing happens by itself.

1. Send an email about `Northstar-Invoice-1042.pdf` to a test address. The receipt asks **Offer this again?** and names the agent, the address and "PDF files whose names start with “northstar invoice”". **Just this once** keeps nothing: `Northstar-Invoice-1043.pdf`'s card shows no saved step.
2. Send again and press **Remember suggestion**: the receipt says it is saved, with **Forget suggestion** beside it. Invoice 1043's card, from the Inbox and from the notice, now shows **Draft an email to** the address under its actions, with what it was saved for. `Hotel-Receipt-May.pdf` shows nothing. Restart Ori: it is still there.
3. Use it. As with **Draft an email**, the next step names the file, the agent and the model and asks again. The draft's **To** holds the address, which the model is never sent, and **Attach original** is off. Nothing is sent before **Send** in the review, and that receipt says the step is already saved.
4. Assign another agent: no saved step on the card, and **When to help** lists none, saying only that one more is kept for another agent, with **Forget it**. Assign the first agent again: it is back. A renamed agent, or a new agent with the same name, sees none.
5. Under **When to help**, switch off **Suggest actions from previous choices**: no row on a card and no question on a receipt, and the saved step stays listed until it is forgotten. The switch is for this workspace's Downloads, whichever agent helps there. Switch it on and press **Forget suggestion**: it is gone, also after a restart. No file, ticket, draft or sent email changes.
6. Only an email that was sent gets the question. "Not sent", "not known", a send the page learned of only later, a copied draft, a summary, a ticket and a move get none. Neither does a name with no leading words, such as a date alone, or one whose words run to its end, such as `Hotel-Receipt-May.pdf`, since that would keep the whole name. A Downloads keeps up to 50 suggestions; Remember then asks to forget one first. The App records reset lists the saved suggestions, and forgets them with the help choice.

```sh
LM_STUDIO_BASE_URL=http://127.0.0.1:19871/v1 ORI_GMAIL_ENDPOINT=http://127.0.0.1:19872/ \
  ./scripts/e2e-fresh.sh --port 8963 --sandbox-env ORI_MAILROOM_SANDBOX \
  --env ORI_SUGGESTIONS_MODEL_PORT=19871 --env ORI_SUGGESTIONS_GMAIL_PORT=19872 \
  tests/downloads-action-suggestions.spec.ts -- -g 'offers it back'
# The restart journey: the same command with --env ORI_SUGGESTIONS_PHASE=1, then 2, 3
# and 4, each after the first with --sandbox <the sandbox the first printed>.
```

## Review a new arrival

1. Open the demo at `http://localhost:8931`. Designate a workspace as Personal HQ. In a second workspace open **Files → Link a folder**. Link the sandbox’s `Downloads` and `Night Drive` directories on the same disk. Leave agent write access off.
2. On **Map**, press Enter on Downloads. Expect an empty desk. Escape returns focus to the same building. Add a disposable PDF directly to Downloads. Bring the browser back into focus and open **Downloads**. Review the PDF and choose **More → Keep here → Review changes → Confirm batch**. Its bytes stay put and the map shows no new files.
3. Put a test ZIP named `Night Drive - Vocals.zip` in Downloads. Return to the map. One new file appears. Open the mailroom, review the match and check the complete destination, including the file name. Cancel and verify the original is untouched.
4. Preview again. In another tab unlink Night Drive through Files. Confirm the old preview. It must refuse without moving anything. Relink the folder, cancel the stale preview and confirm a fresh one. Compare the bytes at the displayed destination. No ticket exists yet.
5. Choose **Create ticket**, check Personal HQ, edit the mixing instructions and press **Create ticket**. Inspect the ticket link in another tab. Expect one backlog ticket. In **History → Undo move**, restore the ZIP. Check the ticket still exists and Map, Inbox and Files now agree on one new file.
6. Review the ZIP again and create a ticket in the second workspace without moving it. Open **All files** to check the original.

## Preview and ask about two files

For the native-reader check, start a fresh `./scripts/demo-server.sh --native-picker 8931` instead of the desktop-suppressed demo. With a configured `with-keys` helper, use `with-keys make check-env` and `with-keys ./scripts/demo-server.sh --native-picker 8931` for the direct Claude API. Use a workspace with an explicitly configured API lead. Link the printed sandbox’s Downloads and Projects folders on the same disk. No agent file permissions are needed. Only use disposable text-bearing PDFs you are comfortable sharing.

1. Put `Willow v1.pdf` (Delivery: June 3) and `Willow v2.pdf` (Delivery: June 7) in Downloads. Open **Map → Downloads → Inbox** and expand the pair. Checkboxes select; filenames preview. Try left/right arrows, **Open in Preview**, then Escape. Check focus, scroll, filters and selection. Preview can change last-used metadata. Ask agent rechecks the file automatically; refresh the Inbox before reselecting for local comparison or a move.
2. Select both. **More → Compare contents** should show **Different contents**, entirely locally. Choose **Explain differences**. Check both filenames, lead, provider and question. Also try **Ask agent** after filtering one selection out. Both files and the hidden count must be shown. A single file's card asks about that file only, one request at a time.
3. Type immediately, even while attachments are being checked. Send with **Allow agent to read these files** off. Expect an explanation that contents are unavailable. Check the box, ask again, verify both dates and read receipts, then ask “How many days later?” (four). **New conversation** must clear the history and grant. Replace a file before sending: expect refusal with your draft intact. Choose **Review updated files**; verify the current names, sizes and dates. Nothing should be sent automatically, and read access must be off again.
4. Back in the Inbox, select both and choose **Move to…**. Pick Projects for one and **Keep here** for the other. **Review changes → Confirm batch → Undo batch** must restore both original files and pending counts. The × only clears selection.

**Chat header:** the saved lead portrait, name, provider and model should match the workspace. Choose **Edit model** in a working conversation. The current model is selected when listed. Cancel or press Escape to keep the thread and consent. Saving a different model changes this workspace’s copy and starts a new conversation with the draft intact, no previous replies, and file reading off. Nothing is sent until you press Send.

**Codex CLI:** use a fresh `wt demo 8931` with your signed-in Codex home (omit `ORI_DEMO_NO_CODEX=1`). A lead already using Codex needs no separate API key. Check **Ask agent** shows the exact model, the Codex notice and unchecked permission. Each Send starts one isolated, tool-free run. Codex handles the connection and may retry; Ori cannot pin its final endpoint or cap generated tokens. Ori times out after 60 seconds and accepts replies up to 12 KiB. A changed sign-in requires fresh review. With the two browser variables below, run `ORI_INBOX_CODEX_MODEL=gpt-6.3-astra node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'live Codex Inbox' --workers=1` (substitute a listed model if needed). Expect no content answer before opting in, the code on page 120 of a synthetic PDF after consent, a grounded follow-up and a clean reset.

**If Send is disabled:** a lead without a model uses **Settings → Default model** and shows **App default**. Ori never replaces an explicit model. Codex requires a subscription sign-in, a CLI that can disable tools, no global Codex instructions and no configured output token cap. Claude Code CLI remains unsupported. For a workspace copy, type a draft, choose **Configure** beside the lead’s name, pick a direct API or local model and **Save model**. This changes that workspace’s copy, not the library agent or the app default. Expect the draft to remain, the recipient to refresh and read permission to stay off. With no compatible provider, use **API Keys** or set up a local model, then **Check again**. With a shared profile, **Open workspace editor** opens the existing editor in another tab. No automatic sends. Run the Claude browser command below with `-g 'Inbox model setup'` on a fresh demo without Codex credentials to exercise this without sending a question.

Chat is limited to eight files and six questions per five-minute review. Expired selections are refreshed on entry if the versions match. Chat shares names, sizes, modification times, the question and this conversation. Opting in adds the document text for TXT, MD, CSV, DOCX or PDF (16 MiB per file, up to 256 PDF pages and 384 KiB of text shared per turn). Verify the final scene of a long, text-bearing PDF. Check the receipts for truncation, missing text and unprocessed pages. On supported Macs, [local PDF reading](enhanced-document-reader.md) uses Korean and English OCR for up to eight pages per file without usable text. Try an installer, a large file and an unavailable provider: check the skipped or unavailable message and return to manual review. Read-only links must not gain batch actions. No persistent chat, tools, folder access or automatic filing. For the automated native journey, set the two browser variables below and run `ORI_INBOX_LIVE_MODEL=claude-haiku-4-5 node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'live Inbox chat' --workers=1`. In a separate fresh demo run the same command with `-g 'live long document'` for the 120-page PDF, expired selection and updated-file checks.

## Review a batch

1. In a fresh demo, link the sandbox’s Downloads, Projects and Records on the same disk. Add two text versions (`Proposal v1.txt`, `Proposal v2.txt`), two numbered photos, two PDFs with similar names and equal bytes, a pair with different bytes, audio and a disposable installer. Open **Map → Downloads**, or **Overview → Review inbox** in a staffed Downloads workspace. No model call or movement should occur.
2. Expand a group and preview one text file. Select exactly two originals and choose **More → Compare contents**. It checks bytes only on this Mac; expect identical, different, or inconclusive (unavailable, changed or over 32 MiB each). Similar names alone prove nothing. Filter to hide a selection; check the hidden count and that **All visible** does not add later arrivals.
3. Use **Move to…** for manual review. Alternatively, with a configured lead, choose **More → Suggest folders**. Expand **Approved destinations** and inspect the exact filenames and destinations before sending. Names and file types go to the lead, with the workspace's approved rules and up to 40 earlier decisions from this folder when there are any: both are listed under **Also sent** (**Earlier decisions to send**, **Rules to send**), and **Ask lead** is refused if either changed since. Try Downloads, one other link, or explicitly select all eligible links. Limits: 200 files, 32 links, 200 destination labels, two levels deep. With no lead, the selection and manual controls must still work.
4. Edit a group, change an individual destination, and leave a proposed new folder unticked. That file and **Decide later** stay pending. Mark an installer **Move to Trash…**. **Review changes** must list every original, even filtered ones. Cancel and verify the original bytes. Confirm again and check actual outcomes. Replace a file or unlink a destination before confirming another batch: expect a named failure, no substitution, overwrite or copy.
5. Reload and use **History → Undo batch**. The Inbox retains the last eight batches separately from Files. Verified moves, Trash entries and Keep decisions return; changed files and occupied names are reported, never overwritten. Tickets are unaffected. Resolve everything with moves and Keep: **All caught up** requires a complete listing, and kept files are still in **All files**. A new arrival reopens the queue.

**What Suggest folders learns.** A confirmed batch (moved and kept files, never Trash or Decide later) and a confirmed Files review in Downloads become earlier decisions the lead sees on its next ask; Undo takes them back. Where the lead had answered, each file is counted as kept, changed or left in place: from 5 outcomes the Inbox, the batch result, Files' review result and the Downloads report show "Last N suggestions: …". A correction made twice, or a reply in Files followed by a Move, is offered once as a rule (**Save rule**, **Edit**, **Not now**); only saving it makes a rule, and it also waits under Suggested rules in Memory. **Learned in Downloads** (beside History) lists the tally, the rules and every earlier decision with **Forget**, **Forget all** and **Learn from my moves in this folder**; Forget never moves a file, and switching off stops recording and sending earlier decisions at once while rules still go with every ask.

No automatic sorting, automatic rules, permanent deletion or implicit access is part of this flow.

## Other checks

- Anchor a workspace to the sandbox Downloads. Home shows one building with a count. Click that count or focus the building and press M. A different directory named Downloads must remain an ordinary link. A missing link offers relinking.
- Check a 390 px dark viewport and reduced motion. A new arrival stays legible without animation. Similar names only indicate possible copies. Try sorting by size and filtering by type. More than 500 entries should show a partial listing. Missing access keeps All files available.
- Opening or closing the inbox must never grant access, start a scan, request model suggestions, extract archives or delete files. Music plugins are outside this flow.

## Browser regression checks

Use a **fresh** `wt demo` for each test (not just each spec). Set `ORI_MAILROOM_SANDBOX` to the exact printed sandbox and `PLAYWRIGHT_BASE_URL` to its localhost URL in a second terminal. The checks verify the running server’s isolated home and the worktree marker before creating fixtures.

```sh
node_modules/.bin/playwright test tests/downloads-living-workspace.spec.ts --workers=1
# New sandbox for each: 'select, filter', 'manual mixed', 'manual fallback'.
node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'manual mixed' --workers=1
```

For the 14-file acceptance test, run a **credential-free** server with `ANTHROPIC_BASE_URL=http://127.0.0.1:19849 ANTHROPIC_API_KEY=local-fixture ORI_DEMO_NO_CODEX=1 wt demo 8931`. Set the two browser variables above, then run `ORI_SUGGESTION_FIXTURE_PORT=19849 node_modules/.bin/playwright test tests/downloads-inbox.spec.ts -g 'approved fixture' --workers=1`. Only the lead response is deterministic: expect nine moves, five undecided; edit one destination and mark one undecided file for Trash. Verify nine moved, one trashed and four pending, reload, Undo twice and verify all bytes. For the separate live check, use a fresh demo started with `with-keys` and the direct Claude API, set `ORI_SUGGESTION_LIVE_MODEL` to a supported Claude API model and run the same spec with `-g 'live Claude'`. Never mix real credentials and the fixture endpoint. Inbox evidence goes to `tasks/evidence-inbox-preview-and-chat/`.
