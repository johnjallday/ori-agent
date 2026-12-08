# Sorting originals in Split view

Run `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/demo-server.sh 8931` on a local Mac. Under the printed sandbox, outside `data/`, make `Documents/Filed/Data/{test.csv,summary.csv}`, a subfolder `Data/Inside`, an empty `Filed/Documents`, and `Filed/Conflict/test.csv` with different contents. In a blank workspace choose **Files → Link a folder** and link the disposable `Documents`. No provider credentials or additional grants are needed.

1. With nothing selected, press **Split view** beside search. Use the disclosure buttons before folder names to expand `Filed` and `Data` on the left. The right tree remains collapsed, and neither pane’s header path changes. Check both CSVs on the left (or use ⌘/Ctrl-click or Shift-click). A checkbox in a different folder won’t join that batch. In the right tree expand `Filed`, then use the trailing **Open Documents** arrow to enter `Filed/Documents`. Browsing either pane has not moved anything.
2. Drag either selected CSV into the empty right pane. The highlighted folder receives **both originals on drop**. Verify `Data` contains only `Inside` and the right pane lists both CSVs. Both pane paths stay put. **Undo** restores the originals. Now press the folder-up icon (**Up one folder**) on the right and drop onto the `Documents` row instead. Open that folder and drag a CSV back left.
3. Restore the starting files. Open `Filed/Conflict` on the right and move both CSVs there. Check the result names `test.csv` as staying behind; its source and destination copies retain different bytes. Undo. Select `Data` itself on one side and open `Data/Inside` on the other: that Move arrow must be disabled.
4. At phone width the panes stack. Without dragging, expand a folder, tick each item’s checkbox, and press the count-labelled **Move** arrow on its side. Repeat using Tab and Enter. **New folder…** beside that arrow names a folder under the *other* pane: an existing name is refused; a fresh name creates the folder only when something moves. Undo removes it if still empty.
5. **Done** restores Preview and the Contents tree. **Move to…** on a Contents selection opens Split view at its parent with the selection on the left. Closing without moving leaves the originals alone. Dragging between rows outside Split view still asks for confirmation.

Listing and move access are unchanged. No copying, cross-link moves, overwrites, or moves into a descendant. Song-specific warnings still require attention, and a stale listing never silently upgrades a selection.

Repeatable real-file check (one test deliberately delays a real review response):

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 19743 --sandbox-env ORI_SANDBOX \
  tests/workspace-files-view.spec.ts -- -g 'split |color and move|ordinary workspace previews' --workers=1
```
