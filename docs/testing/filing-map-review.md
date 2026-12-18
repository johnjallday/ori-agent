# Historical: review files from the map

> Only for pre-retirement builds. For current checks, see
> [legacy management](filing-in-current-workspace.md).

Run the Chromium journeys against a freshly built server with disposable HOME and data:

```sh
./scripts/e2e-fresh.sh --port 8974 --sandbox-env GROUNDS_SANDBOX tests/hq-grounds.spec.ts -- --workers=1
```

Use a free port, installed Go/npm dependencies and Playwright Chromium. No API key or real Downloads folder is needed. Native 200% zoom uses a disposable browser profile. Screenshots land in `test-results/hq-grounds-*/`.

Reference views: [expanded desktop review](filing-map-review/expanded.webp) · [single-column phone preview](filing-map-review/phone-preview.webp).

## Try it by hand

1. Start `./scripts/demo-server.sh --open 8974`. In a disposable workspace, install Filing and approve **only a synthetic Downloads folder**. Give it 12 settled files with unrecognized extensions, `note-a.qqq` through `note-l.qqq`. Use manual scans, **Scan now** and **By kind** if asked for a filing method.
2. Open **Map → Filing** (choose **Grounds** in HQ). On a desktop the panel is centered over the dimmed map; on a phone it fills the screen. The first filename, its **Unknown type** label and **Choose folder** appear before any destination box.
3. Use the per-file menus to choose **Move to Documents** for `note-a.qqq` and **Move to Images** for `note-b.qqq`. Neither file moves yet. Scroll partway down the review and press **Expand**. **Downloads after filing** lists the two names under their respective folders and the other ten under **Staying in Downloads**. The footer reads **2 will move · 10 will stay**.
4. **Restore** brings back the same place and choices. Press Esc: focus returns to the station, the map hasn't panned, and all 12 files are still loose. Reopen and press **File 2 files** once. Check the receipt and the folder: only those two files moved, to the previewed folders. A pending File request must finish before dismissal.
5. Repeat at phone width and at browser zoom 200%: the preview is below the list, not squeezed beside it. Tab through a long filename and the last choice; neither the footer nor the edge of the panel should hide the focused control. **Back to map** stays available.

## Negative checks

- Scan `score.pdf` and `score copy.pdf` with different lengths. **Possible copies** compares names, sizes and dates, not contents. An empty review offers no files to choose.
- While a changed choice is saving or a plan recheck is stale, File must wait. If a save fails, there must be no current move forecast or enabled File button. See the stale-plan and failed-save cases in `internal/web/static/js/modules/file-janitor-console.test.js`.
- Sending to a workspace and moving to Trash are not local folder moves. Trash still needs its count-specific acknowledgement.
- **Overview → Stations → Filing** and a fresh `?mode=map&panel=file-janitor&tab=review` link open the ordinary console. The method chooser, scan rules, folder permissions, file operations and station positions are unchanged.
