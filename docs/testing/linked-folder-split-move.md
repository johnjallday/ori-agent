# Move within a linked folder

Run `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/demo-server.sh 8931` on a local Mac. Use the printed URL and sandbox, not personal documents. Under the sandbox (outside its `data/`), make `Documents/Filed/Data/{test.csv,summary.csv}`, a folder `Data/Inside`, an empty `Filed/Documents`, and `Filed/Conflict/test.csv` with different contents. In a blank workspace open **Files → Link a folder** and choose this disposable `Documents` folder. No provider credentials or new permission grants are needed.

1. Expand `Filed` and `Data` in Contents. Select the two CSVs, not `Inside`, with ⌘/Ctrl-click. For keyboard only, arrow between rows and Ctrl-Space to toggle. Open **Move to…**. Browse `Filed/Documents` on the right, leaving it closed on the left. Check both source paths, the destination path, and **Move 2 files**. Cancel: both originals and the selection remain in place.
2. Repeat and press **Move 2 files**. Check the two originals in their new folder on disk, no CSVs in `Data`, and the open destination's file count. Press **Undo** if offered: the two originals return. **Done** restores Preview. Dragging within Contents outside move mode still asks for confirmation.
3. Choose `Conflict` instead. A confirmed batch can move one file and leave one: the result names the file that stayed. Check both copies of `test.csv` retain their original bytes. Undo. Select `Data` itself and choose `Data/Inside`: confirmation must stay disabled.
4. In the source folder choose **New folder…**. An existing name is refused. Enter an unused name; no folder appears on disk until confirmation. Undo the move: the new folder is removed if still empty.
5. At phone width, the destination step summarizes the selection. Tab and Enter work without dragging. Cancel returns to Contents; after a confirmed move, **Choose files** allows a new batch for the same destination.

The destination tree lists folders only, not the files' previews. This feature doesn't copy files, move across linked roots, or change which originals Ori may move.

Repeatable local check (real files; one deliberately delayed review response):

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 19743 --sandbox-env ORI_SANDBOX \
  tests/workspace-files-view.spec.ts -- -g 'split |color and move' --workers=1
```
