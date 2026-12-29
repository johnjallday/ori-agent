# Everyday Documents: first look and return

In this feature worktree, in zsh:

```sh
source scripts/wt.sh
ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo 8931
```

Open `http://localhost:8931`. Use **only** the printed sandbox's `home/Documents`, never your own Documents. For an automated Chromium walkthrough, leave that sandbox fresh and run in another terminal in the same worktree:

```sh
ORI_DOCUMENTS_LOOK_SANDBOX='<printed demo sandbox>' PLAYWRIGHT_BASE_URL=http://localhost:8931 \
  npx playwright test tests/documents-intelligent-first-look.spec.ts --project=chromium --retries=0
```

To exercise the live model path instead, start another fresh split-profile demo with `with-keys` wrapping `wt demo` and pass `ORI_DOCUMENTS_LOOK_CLAUDE=claude-sonnet-4-6` to Playwright. This opts into a Claude API call using 11 synthetic folders and one loose filename. Click **Choose files and folders**, check the destination and selected names and use **Ask Arthur**. Look for the name-specific observation under **View evidence**. Under **More options**, check that the question carries into **Answer Arthur** and suggested folders start unchecked. For example, Flights, Hotel bookings and Itineraries can make sense together without sharing a prefix. A group is optional. Check that reopening retains the report and that chat shows the observation once with setup folded away.

Opening a report sends nothing. For eligible saved names, **Choose files and folders** opens a preview. Check the provider and model next to **What you’re asking Arthur**. Expand **Review … selected names**, uncheck a name and verify it disappears from both the list and **Full instructions and data**. **Keep it local** sends nothing. Only **Ask Arthur** shares the selection. The button uses your manager’s name. During the request it shows **Working…** with animated dots, or steady dots with reduced motion. **Stop review** remains available. If a model is unavailable or the reply is invalid, verify that the local summary remains available.

For manual testing, use a separate fresh demo. In its `home/Documents` make `UAD Amps`, `UAD Bass`, `UAD Keys`, `UAD Synths`, `UAD Notes` and `Invoices`. Put `Sessions.txt` inside `UAD Notes`. Add a loose `Invoice-123.txt` containing `Synthetic invoice due 2028-03-21`. Finish onboarding with a Personal HQ. As the local owner, use **Home → Quick setup → Not now → Documents**, set up the workspace and hire a manager (e.g. Arthur). Leave search and indexing off. For the repeatable fallback journey below, leave the manager and system default model unset.

1. **Documents → Overview → First look**. Choose **Not now** and check that focus returns to **First look**. Reload and confirm no ticket started. Return and approve **Start first look**. Reopen **First look** to see the shared word for five folders. Check that **Map → Arthur** opens the same report. Under **More options**, check that all six folders are unopened. **Choose folders to list next** → select only `UAD Notes` → **List selected folders**. Expand the list again to see `Sessions.txt` without its contents.
2. **Back to report → Review collections**. In **Collection name**, enter **Studio tools**, uncheck `UAD Notes` and **Save collection**. Choose **Just this collection**. Reopen and choose **Revisit collections**. Confirm four members, `UAD Notes` separate and original paths unchanged. Check **Collection history**, **Undo decision**, then **Skip this suggestion**. Reload and check for a single summary of the skip. No rule, read or move should occur.
3. **More options → Find by name**. Filter for `Invoice`, save a favorite and reopen. Cancel a one-time read, then review and approve one local excerpt. Close and reopen to check that the excerpt is gone. Under **More options**, expand **Library, weekly review and access**. **Weekly review** shows saved modification dates.
4. **More options → Tell me how you organize**. Enter a preference for leaving open invoices loose. Review your wording, save, correct, then forget. Check workspace Memory. No preference moves files. **More options → Setup options** still opens the original report.
5. On supported Macs, open **More options → Library, weekly review and access** and use **Folder access** to review and allow filenames. Check the favorite before indexing. Expand **Documents · Filenames only** and explicitly approve local indexing. **Weekly review → Review date** shows the invoice, passage and date. **Not now** creates no ticket. Only **Confirm HQ ticket** saves the follow-up.

See [Folder collections](documents-folder-collections.md) for the restart, search, Files and preference checks.

Check narrow and wide screens in both themes. A replaced group member, changed manager or repeated save of the same revision must not apply a stale choice. Empty or unrelated names must not invent a group. Missing coverage must be visible. No automatic filing, monitoring or scheduled review is part of this feature. Guided, hired and linked workspaces retain their own reports.
