# Documents folder collections

First look leads to a few questions in the manager’s chat. For model-assisted collections use **More options → Suggest tags → Ask Arthur**. Locally suggested collections and the Library keep their existing review controls. See [First look checks](documents-intelligent-first-look.md) for the questions and for saving `BASE.md` inside the Documents workspace.

In the feature worktree on macOS, in zsh:

```sh
source scripts/wt.sh
ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo 18931
```

Open http://localhost:18931 as the local owner. Use only the printed sandbox’s `home/Documents`, **not** your own Documents. Create `UAD Amp`, `UAD Bass`, `UAD Keys`, `UAD Synth` and `Invoices` there, plus one loose `Loose.txt`. Complete onboarding with Personal HQ. Under **Home → Quick setup → Not now → Documents**, set up a workspace and hire Arthur without a model. Leave filename and content indexing off.

1. **Documents → Overview → First look → Start first look**. Reopen **First look** and check the shared-word explanation and counts. **Map → Arthur** also opens the saved report. Choose **Review collections** and check the four selected UAD folders. **Add folder** offers `Invoices`, not the loose file. Leave it unchecked.
2. Name the collection **Studio tools**. **Save collection → Open collection** should show four links. Close and open the same title from **Overview**, **Documents Library → Shelves**, and a Library search for `studio tools`. **Show in Files** selects the original folder without expanding it.
3. **Edit collection**, uncheck `UAD Bass`, **Save changes → Just this collection → Undo**. Four links return, Memory is unchanged, and **Collection history** shows the suggestion, exception and undo.
4. Repeat the correction. **Remember preference** opens editable wording; nothing enters Memory until **Save preference**. Undo the edit and original save to see the suggestion again with the confirmed preference. Try **Correct preference** and **Forget preference**. A preference is not file access.
5. On a fresh suggestion, **Skip this suggestion** and reopen. No collection or preference appears. Try a stale editor in another tab; a conflict must not overwrite a newer choice. Rename a synthetic member on disk and put a different folder at the old path. The link must show unavailable, not select the replacement. An old kept group needs an explicit save; conversion preserves its name and exceptions.

## Progressive discovery

1. In a fresh isolated profile, add `Trip A`, `Trip B`, `Trip C`, `Tax A`, `Tax B` and `Tax C` to the example above before starting First look. Check for three suggestions. **More options** shows a **Local summary**, 12 names listed and zero checked by the manager. Use **Back to report → Review collections**. Switch between them by keyboard and check that only one editor appears.
2. Rename UAD to **Studio tools**, exclude `UAD Bass` and save. Skip Trip and choose **Back to report → More options**. Check progress before choosing **Finish later**. The four UAD and three Trip folders count as reviewed. **Ungrouped** includes `UAD Bass`, all Trip and Tax folders, and `Invoices`. Overlapping links count each folder once.
3. From **Overview → Resume discovery** or **Documents Library → Shelves → Resume discovery**, check that Tax is next without another listing or model call. Save Tax. Search for both titles separately. Edit and undo Tax; Studio tools must not change. Trip stays skipped until explicitly undone.
4. For the 1,200-folder journey run `large` below. **List next page** adds up to 500 entries without sending names. If the directory changes, **Restart listing** keeps earlier decisions and rechecks from the beginning. In Library, **Review saved names with the manager’s model → Review saved names → Keep it local** sends nothing. The prompt includes checkboxes for earlier names. Checked folders include eligible names one level inside by default. Use **Top level only** to exclude all nested names. Use **View exact prompt** to verify that only checked names and their grouping by parent are included. All names share the 96-name and 12 KiB limit. **Show in Files** must select a later-page original collapsed and refuse a replacement.

Discovery never moves, tags, indexes, reads file contents, changes permissions or writes preferences. Listing a folder’s children and reading a document remain separate choices. Guided, hired and linked reports retain their own entry points.

## Ungrouped

1. Open **Documents Library → Shelves → Ungrouped**, or choose **First look → More options → Ungrouped → Browse Ungrouped**. Search across all listed folders, not just the 50 rows on screen. **Pending review** includes open suggestions, **Left separate** includes skips and exclusions, **No match found** covers checked names without a suggestion, and **Not yet checked** covers the rest. An open suggestion takes precedence over an overlapping skip. Opening, filtering and paging send nothing to the model.
2. Select two folders across filters. Check the hidden count, then **Create collection**. Verify both names before saving. Select one more and choose **Add to existing collection**. Undo the addition and then the creation. Folders return when their last link disappears. A matching pending suggestion can be saved directly; creating from a skipped set does not undo that skip.
3. Select two names and choose **Ask manager → Cancel**. No request should run. **Review selected names** sends only the displayed selection, including any previously checked names, with no extra context. No model? The selection stays available for manual grouping. The isolated `large` journey checks the two-name request and unchanged Memory, access and originals. There is no need to empty Ungrouped.

## Repeatable Chromium journeys

Stop the manual demo first. Run separately with ports 18931 and 8940 free. The overview, music, skip, discovery, large and teach journeys use a local scripted model fixture, not an external provider. Music, discovery, large and teach restart the real server against the same split profile. The large journey checks Music Production, Travel and Tax Records, then a collection spanning two batches. Screenshots go to `tasks/evidence-progressive-collection-discovery/`. The teach journey writes to `tasks/evidence-teach-my-manager/`.

```sh
./scripts/e2e-documents-collections.sh 18931 overview
./scripts/e2e-documents-collections.sh 18931 large
./scripts/e2e-documents-collections.sh 18931 discovery
./scripts/e2e-documents-collections.sh 18931 music
./scripts/e2e-documents-collections.sh 18931 conversion
./scripts/e2e-documents-collections.sh 18931 skip
./scripts/e2e-documents-collections.sh 18931 unrelated
./scripts/e2e-documents-collections.sh 18931 unavailable
./scripts/e2e-documents-collections.sh 18931 teach
```
