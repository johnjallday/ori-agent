# Historical: verify the Filing station

> Only for pre-retirement builds. For current checks, see
> [legacy management](filing-in-current-workspace.md).

Use a disposable HOME, not your own Documents or Downloads. From the feature
worktree in zsh, `source scripts/wt.sh` and run
`ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo`. Open the printed local
URL. Use only synthetic files under that demo's `home/Documents` and
`home/Downloads`. No model is needed to build, place, file or undo. A live
first-lines read requires a configured direct Claude API model and sends excerpts
only after the separate read approval. Do not use personal files to test it.

## Home map: place a hire, then open its station

Use the split demo above, with a hired assistant, a built HQ and an available model. Put a synthetic loose file in each of the demo's Documents and Downloads folders.

1. Open the guided **Add folder → Documents** review from the assistant’s Home handoff. Edit the goal and agent choices. Press **Choose map location** and move the building preview. **Back to folder** or Esc returns to the same edited card. No agent, workspace or first ticket should exist yet.
2. Enter placement again. Click an occupied building: the preview stays active. Click open ground: exactly one Documents building appears. Reload and check its position. Repeat with Downloads using arrow keys and Enter. If layout saving fails after a hire, **Retry position** acts on the already created building, not the hire.
3. On the Documents workspace's **Map**, open the Commander's Filing offer. **Not now** grants nothing. **Build a Filing station** opens the scope review; **Build the station** confirms. During construction expect progress, not another offer. Close Filing. Without reloading, the Commander offers **Open Filing station**. Open it: the existing console appears without a build or scan.
4. From Documents **Details → Open in chat**, revisit the original look. Check its findings and use **Open Filing station**. On the Downloads workspace Map, still without a station, expect **Build a Filing station** and **Not now** instead.

The Home tree and chat hire flows keep their immediate hire buttons. This check does not grant file-content access or exercise moving files. For a repeatable check with a real server, a loopback model fixture and a forced layout-only retry:

```sh
LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1 LM_STUDIO_MODEL=ori-synthetic-model \
  ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 8957 \
  --sandbox-env ORI_FOLDER_PLACEMENT_SANDBOX tests/folder-hire-placement.spec.ts -- --workers=1
```

## Documents: from the pile to Undo

1. In the demo Documents folder, make `Orders`, `Photos`, `Trips` and `Work`.
   Add eight `order-N.txt` files, four `note-N.txt` files, and `estimate.txt`.
   Let new files settle before the scan. In a personal HQ choose **Create a
   workspace from Documents**, confirm the reviewed draft, open the manager’s
   invitation on the map and press **Start first look**.
2. Open the workspace **Map**, not Home. The manager can show 13 loose files.
   **Not now** and bringing the offer back do not install or scan. Open **Build
   a Filing station**, review its folder and scope, leave watching unchecked,
   and press **Build the station**. The open depot shows the first scan. All
   source bytes stay put; there is no `Filed/` directory.
3. Open the depot. Choose **Into my folders**. The eight order files start on
   Orders. Add Trips by name; select `estimate.txt` and activate **Move here**
   by keyboard. Drag a note to Trips; place a second note on **New folder** and
   name it Invoices. Before File there are 11 ready, two loose and no Invoices
   on disk. A taken folder name must not silently adopt the existing folder.
4. Press **File 11 files**. Inspect the folders and receipt. Under **Start from
   these placements next time?** only the order pattern is checked. Press
   **Done**, add three more `order-N.txt` files and `postcard.txt`, and **Scan
   now**. If the earlier review is pinned, select **Show the newer scan**.
   Three chips say **From last time**. The Map shows four waiting; none moved.
5. Open **History → Undo all**. The eleven original files return. A created
   directory that cannot be safely removed stays in place with an explanation.
   Rename Orders in this disposable folder. **Settings → Saved placements**
   marks the destination broken; Remove changes the preference, not the files.

On a hired Downloads folder, **Set it up** recommends Filing but does not
build it. With no destination shelves, choose the suggested **By kind** after
Build. `Filed/` appears only when you press File. **Send to another workspace**
opens the separate connection card; it is not permission to send.

Also try selecting and moving by tap at a narrow width and 200% scale. Deny an
optional read: no file opens and the picture stays unchanged. Replace a source
between review and File: it must not overwrite anything. Look in Filing History
for an earlier kept Documents review; its own File and Put back still check the
current folder. No automatic filing, folder moves, cleanup by path, or change
to the Home map is in scope.

## Documents: return to a review

Use the split-profile demo above. Put `Acme-proposal.pdf` in the demo's
`home/Documents`, let it settle, and scan it with monitoring off. Open the
Documents workspace **Map → Filing station → Review**.

1. Under **Since last review**, the first scan establishes a baseline. Choose
   **Review files → Waiting for…** beside the proposal. Enter `client signature`
   and press **Save reason**. Reopen Review: the note is visible without
   expanding the list. An unchanged rescan produces no new filing candidate.
2. Add a settled receipt, edit the proposal **in place**, and scan again.
   **Review just changes** shows the receipt as **New**, the proposal as
   **Changed**, and asks **Still waiting for client signature?**. Reopening the
   same scan keeps the comparison. Check both source files are still in place.
3. **Still waiting** confirms the current version, **Edit reason** changes the
   note, and **Bring back to review** removes it. Scan again for a fresh filing
   choice; none of these actions is permission to move the file.
4. Set a note, then replace the proposal with a *different* file at that name.
   Its next scan must not inherit the note. Change the approved folder; the
   previous comparison must not appear. Relinking back starts a new baseline.

This is a comparison of observed loose files, not a backup, deletion report,
content check or watcher. If stable file identity is unavailable, a same-name
file is **Not compared** and can't inherit a waiting note. The reproducible
browser check runs against a real server and needs no provider key:

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 8984 \
  --sandbox-env ORI_RETURN_REVIEW_SANDBOX tests/documents-filing-return.spec.ts -- --workers=1
```

## Repeatable isolated checks

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh \
  --sandbox-env ORI_HQ_FIRST_VISIT_SANDBOX tests/hq-documents-first-look.spec.ts
./scripts/filing-first-run-check.sh matrix
./scripts/filing-first-run-check.sh upgrade
```

For the first command, `ORI_STATION_SAVED_REVIEW=1` seeds a historical kept
view before Build; `ORI_STATION_THEME=light ORI_STATION_REDUCED=1` repeats the
combined journey with reduced motion and a light theme. The ordinary run uses
a controlled response to test cloud disclosure and decline, not a live provider.

For the report’s **Set it up** route, use `ORI_STATION_ADVICE=partial` or
`complete` with the first command. The manager’s recommendation finishes without
changing its toolbox, installing Filing or leaving a clock running. Both can
proceed to **Build**: the partial case offers no count and the station scans 13
top-level files, not the 2,001 nested files. The complete case also tests File
and Undo. `ORI_STATION_ADVICE=before-look ORI_GUIDED_LOOK_EMPTY=1` builds from
the manager menu and scans an empty folder without starting the manager look.
To check an already
affected workspace, use `ORI_STATION_ADVICE=legacy-seed` with `--rev f7c2c5d15`,
then `ORI_STATION_ADVICE=legacy-check` with `--sandbox <printed sandbox>` on
the current build. Viewing the old receipt does not change permissions. A
separately reviewed Build can then install Filing and run its first scan.
