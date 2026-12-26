# Desktop Workbench — manual check (macOS)

From this branch in zsh, run a fresh, isolated server:

```sh
source scripts/wt.sh
ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo 8964
```

Use `http://localhost:8964`. Only seed `<printed sandbox>/home/Desktop` and
`<printed sandbox>/home/Documents`, **not** your real folders. No model or key
is needed. To run the browser fixture instead of seeding by hand, run this in
a second shell **before** using the fresh demo (substitute the printed path):

```sh
./scripts/e2e.sh --port 8964 --env 'ORI_WORKBENCH_SANDBOX=/absolute/ori-demo.XXXXXX' tests/desktop-intelligent-workbench.spec.ts
```

For manual testing, create both sandbox folders first. Put `Studio Recording v1.wav`,
`Studio Recording v2.wav`, `Studio Recording Notes.txt` and `Rehearsal Schedule.pdf`
on the sandbox Desktop. Add two small PNGs named `Screenshot 2025-01-01 at 12.10.10.png`
and `Screenshot 2025-01-01 at 12.10.11.png`; set one modification date to 14 days ago.
Set up My HQ, then Home → Quick setup → Not now → select Desktop only → Set up 1 workspace
→ Hire 1 manager. Use any name, and check it appears on the desk.

1. Desktop workspace → Overview → Open workbench. Choose **Not now**: no
   listing or first-look ticket. Reopen, read the model disclosure and start
   the look. Expect one suggestion based on names and recent changes. Reload:
   the same ticket, no automatic previews. Map → Desktop opens the same desk.
2. Review group, exclude the notes, rename and save. Reopen: only the two
   recordings belong. Keep the schedule visible from Ungrouped files. Neither
   group nor schedule appears in cleanup. Select the schedule to create a
   separate reminder; check Tickets. No paths changed.
3. Screenshots → Select all → Clear selection. Drag across both dates or click
   one row and Shift-click the other. Check the count; dragging from a checked
   row clears the range. No images should load yet. Compare two → Keep both. Select just one →
   Link to… → reminder. Check the exact name, cancel, then repeat and confirm.
   Shortcuts opens the ticket; it receives no attachment or new access.
4. The line under the title reads “Keeping only what you’re on now · done with
   a screenshot after 30 minutes”. Change → 30 days → Save in Memory. The
   14-day capture drops out of cleanup, not out of Screenshots. Change to 7
   days: it is suggested again. Change to It’s my pile: only old screenshots
   and empty folders are suggested. Change to Keep it empty: everything you
   have not kept or put in a set is. Memory holds one line for the style and
   one for the wait; removing a line returns that choice to its start value.
   HQ cleanup offers only older, unprotected captures, names the saved wait
   and has no Change. `ORI_STYLE_SANDBOX` runs these choices as
   `tests/desktop-style-line.spec.ts` on another fresh demo.
5. Mark the group finished. Both files stay on Desktop. In a workspace with
   an **already authorized writable, same-disk** Documents link, choose Move
   to… → Documents, cancel and check both paths. Repeat, confirm, inspect the
   receipt, Undo, then check Decision history, both originals and the untouched
   note. The fixture sets up a separate Files-capable seat and explicit link;
   a listing-only manager alone does not grant write access.

Repeat in dark mode at phone width. Try a read-only link, disconnect a
reviewed destination, replace a selected file, or replay a confirmation:
no newly authorized move. A missing original must not match its replacement.
An unsupported image retains its name. Test Trash only on a disposable file;
recover from system Trash, not move Undo. No automatic filing, monitoring,
indexing or system Desktop rearrangement is part of this feature.
