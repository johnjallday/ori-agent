# Edit a Quick note without creating a second note

Use a disposable notebook, not your own. From this worktree in zsh, `source scripts/wt.sh`, then `wt demo 8931`. Open `http://localhost:8931` and build Personal HQ with Notes included. No provider key is needed. Editing requires a notebook Ori set up and a filesystem that supports guarded replacement (atomic name exchange on macOS or Linux).

1. In the HQ map, open **Notes → Quick note**. Save `Buy mac mini` to Inbox. Select its slot and note the filename and capture date.
2. Choose **Edit**, put the caret on the line and choose **Turn line into to-do**. Choose **Add to-do**, type `Compare memory options`, then **Save**.
3. Choose **Read full note**. In My Notes, check the first item. Reopen the note in HQ: only the first item is checked. Focus it and press Space. Reopen My Notes: both items are open. There is still one capture with the same filename and date.
4. Edit the prose in My Notes, then **Cancel**. Nothing on disk changes. Try again with **Save**; HQ should show the new prose.
5. Open both readers. Leave a draft unsaved in one. Change the same file externally **inside the demo notebook**. A toggle in the other reader must fail without looking saved. Saving the draft must leave the external change alone and the draft available to copy.
6. Connect a read-only notebook and select a note in both readers. Neither should offer Edit or checkboxes. Other note kinds and tracked tickets/follow-ups are outside this feature.

To run the same journey automatically on a fresh server:

```sh
./scripts/e2e-fresh.sh --port 8973 --sandbox-env EDIT_NOTES_SANDBOX \
  tests/editable-quick-notes.spec.ts -- --workers=1
```
