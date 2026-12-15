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

To exercise the live model path instead, start another fresh split-profile demo with `with-keys` wrapping `wt demo` and pass `ORI_DOCUMENTS_LOOK_CLAUDE=claude-sonnet-4-6` to Playwright. This opts into a Claude API call using 11 synthetic folders and one loose filename. Look for a name-specific observation, a question that carries into **Answer Arthur**, and suggested folders with nothing checked. For example, Flights, Hotel bookings and Itineraries can make sense together without sharing a prefix. A group is optional. Check that reopening retains the report and that chat shows the observation once with setup folded away.

An older local report without group decisions can explicitly **Review saved names with the manager’s model**. Opening the report or expanding that disclosure does not send anything. **Review saved names** sends only the saved top-level names. An unavailable model or invalid reply leaves a labeled local summary and a question, not a claimed model review.

For manual testing, use a separate fresh demo. In its `home/Documents` make `UAD Amps`, `UAD Bass`, `UAD Keys`, `UAD Synths`, `UAD Notes` and `Invoices`. Put `Sessions.txt` inside `UAD Notes`. Add a loose `Invoice-123.txt` containing `Synthetic invoice due 2028-03-21`. Finish onboarding with a Personal HQ. As the local owner, use **Home → Quick setup → Documents**, set up the workspace and hire a manager (e.g. Arthur). Leave search and indexing off. For the repeatable fallback journey below, leave the manager and system default model unset.

1. **Documents → Map → Arthur → Documents first look…**. Decline with **Not now**. Reload: no ticket started. Return and approve **Start first look**. Open Arthur: five folders share a first word; all six are unopened. **Choose folders to list next** → select only `UAD Notes`. Now `Sessions.txt` appears, but not its contents.
2. In **Collection name**, enter **Studio tools**, uncheck `UAD Notes` and **Save collection**. Choose **Just this collection**. Reopen: four members, `UAD Notes` separate, original paths unchanged. Check **Collection history**, **Undo decision**, then **Skip**. Reload: no repeated suggestion, rule, read or move. **Setup options** still opens the original report. See [Folder collections](documents-folder-collections.md) for the restart, search, Files and preference checks.
3. **Find by name** → filter `Invoice`, save a favorite and reopen. Cancel a one-time read, then review and approve one local excerpt. Close and reopen: no excerpt remains. Expand **Library, weekly review and access**. **Weekly review** shows saved modification dates, not due dates inferred from names.
4. **Tell me how you organize** → enter a preference for leaving open invoices loose. Review your own wording, save, correct, then forget. Check workspace Memory. No preference moves files.
5. Separately choose **Build a Filing station → Build the station**. On the Map open **Filing → Into my folders**. Place the invoice on `Invoices` if needed. **Preview filing paths** must show `Documents/Invoice-123.txt → Documents/Invoices/Invoice-123.txt`. Cancel and check the original, then place again, preview and confirm **File 1 file**. Check the receipt and destination. **Undo all** restores the original path and contents.
6. On supported Macs, expand **Library, weekly review and access** and use **Folder access** to review and allow filenames. Check the favorite before indexing. Expand **Documents · Filenames only** and explicitly approve local indexing. **Weekly review → Review date** shows the invoice, passage and date. **Not now** creates no ticket. Only **Confirm HQ ticket** saves the follow-up.

Check narrow and wide screens in both themes. A replaced group member, changed manager or repeated save of the same revision must not apply a stale choice. Empty or unrelated names must not invent a group. Missing coverage must be visible. No automatic filing, monitoring or scheduled review is part of this feature. Guided, hired and linked workspaces retain their own reports.
