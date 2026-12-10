# Workspace next action

Ordinary workspaces share **Next action** priority in Map and Overview (the internal
`details` key is unchanged). The Map, stations, agent controls, Memory, and the
ticket board remain available. Group maps, Personal HQ, and dashboards keep their
existing journeys. A next action about work opens the ticket; see [One work-item
model](architecture/work-item-model.md) for what a ticket and a run are.

Team, Conversations and Stations use compact entries; full agent controls and editors keep
their existing owners. See [Workspace navigation](workspace-navigation.md) for the
old-control destination map, canonical Tickets history, mutable-panel guarantees,
and the unresolved configured first-goal admission boundary.

## How recommendations are chosen

The shared resolver uses the existing ticket/task presentation and Filing's public,
identity-bound action summary. It does not identify capabilities or starter tasks
by their names, hide tasks, or change their completion state.

Priority, highest first:

1. Tickets needing attention.
2. A folder manager's question, plan, or other decision that needs a person.
3. The current linked-folder look: the oldest waiting report, otherwise a look or setup in progress. For an eligible waiting Downloads report, show the files that ask first, then a recent undoable review, otherwise the usual report entry. **Read the report** remains available beside the Downloads action while it waits.
4. Filing repair, setup, or consent.
5. Files awaiting review.
6. Running tickets, then an active file scan.
7. Other actionable tickets, then unknown ticket states.
8. Confirmed ticket results or filing receipts, then unread messages.
9. Loading/unavailable sources, Filing's manual, paused or watching state, or a linked folder's **Look around** offer.
10. In an otherwise idle workspace, a closed Downloads report can still name loose or new files. If none ask, an undoable review less than 24 hours old at the last read can say what moved. Otherwise, **No open work**.

The Downloads sign uses the same count as the band and report, even when a ticket takes the band. **Suggest folders…** opens Files’ list of places without asking the lead; selecting a place starts the review in Files without answering the report. **Undo in Files** navigates to the recorded move, not an undo request. Counts refresh on page entry, an explicit read or a Files move/undo, never on a timer. See [Review selected downloads](testing/split-view-folder-suggestions.md).

Running work stays visible alongside a higher-priority recommendation. Task ties
use the existing task ordering. Results compare recorded completion times, never
invented activity timestamps; filing results come from unfiltered History,
independently of the console's current filter.

Loading and unavailable sources are explicit. A failure in one source does not
hide usable actions from another. **Retry workspace status** only rereads state.
An idle agent is **Ready to help**; queued work is still **Waiting**. Zero
specialists and empty Memory are not missing-setup conditions.

## Folder setup asks once

On the Map, a reviewed attached folder gets a note from its manager:
**Prepare a filing preview for Downloads?** → **Review folder access**. The
manager shows **Waiting for permission** instead of the completed-hire prompt.
The note and the Filing station open the same permission review. An urgent
ticket can still take priority, and Tickets stays in workspace navigation.

In Overview the setup action still reads **Let Downloads Manager file Downloads**
→ **Review permission**. Both views open **Allow filing in Downloads**. Hiring or
opening the review never grants access. Explicit confirmation creates or reuses
Filed/ on disk and scans top-level names, types, sizes, and dates once, without
opening file contents. Watching and daily scans are optional and off by default.
Every move or action to Trash still needs separate approval.

Before that permission, Overview's completed folder banner says **Downloads Manager is
hired. One step left: allow filing.** The never-configured summary is hidden
while Next action shows this setup ask, so Overview asks once. It stays available
when an attention ticket outranks setup, or for revoked access and repair. Once
allowed, the ordinary completed banner and Filing summary return. With no
reviewed attached folder, the setup ask is **Choose the folder to file**, and
its field starts empty.

## Saved messages and filing updates

A newly ready workspace can save a lead welcome quietly. **New message** does not
open chat, change the recipient or overwrite a draft. **Open message** / **Ask
[lead] · New message** explicitly opens that exact saved conversation, subject to
the existing draft/reply/New/creation guards. Only actual visible, unblocked
message exposure marks it seen—not page entry, hidden hydration or a preview.
An unread welcome does not displace completed-result or urgent ticket actions.

Filing counts come independently from current saved Filing batches and
permission, even if the lead or conversation is unavailable. **Review files**
opens current Review; reading chat does not clear pending files, and reviewing
files does not mark a message seen. During the first linked-folder preparation,
Filing shows **Preparing your preview…**. Once the saved batch and current count
agree, the Map says **Nothing moved** and **Review preview** opens the real batch.
**Back to map** leaves it available at the Filing station. Empty or unavailable
results are not presented as ready batches. The first verified map handoff
highlights Filing once; reduced motion uses the same text without animation.
**Source details** separates the last saved batch, observation, message delivery,
and seen times. Later scans refresh counts,
not historical welcome prose. Qualified last-known counts are not action authority.

Home Updates groups these two signals per workspace. Map tiles and Tree rows
carry distinct textual labels, separate from ticket attention/library counts.
Use the Map tile's Shift+F10 menu for keyboard update destinations; Tree update
links are native links in its row keyboard order. **Check next workspaces** is
explicit: a partial page never says the whole tree is clear. Refresh/return keeps
focus, view state and current console selections with their existing owners.

See [Workspace updates architecture](architecture/workspace-updates.md) for
identity, paging, migration, exposure and lifecycle boundaries.

## File review remains in Filing

On the **workspace Map**, an eligible saved folder look can show a pile and a
station plot before Filing exists. The manager's invitation opens a permission
card, not a scan. Not now leaves it unbuilt. After Build the depot opens the
existing Filing console. A later scan can show both how many files are waiting
and how many already have a place from last time. Those counts are not approval;
File is still a separate press. None of this places a building on Home.

**Review files** opens the existing console. Setup, consent, repair and result
links also open their existing destinations there. Opening guidance does not
start a task, scan, preview, move, or Trash operation. The console may read state
and mark its existing map parcels seen.

- **Scan now** is an explicit console/card action.
- Move/Trash choices and a same-batch confirmation survive refresh and view
  changes. A changed workspace, folder or batch invalidates old authority.
- Filing receipts distinguish applied, failed and changed-since-preview files.
  A mixed outcome is not reported as complete success.
- **Undo move** appears only where the existing History owner permits it.
- Old guidance buttons recheck the current recommendation before dispatching.

Keyboard focus returns to the opener's live replacement. If a read temporarily
removes the primary, focus stays in the Next action region until it settles.
Escape can close the preview preparation panel without canceling accepted work.
A late result updates Filing without reopening the dismissed panel or taking
focus. A pending **File** operation retains its existing dismissal guard. Stable
status announcements avoid repeating unchanged recommendations on polls.

## Validation and safe reproduction

Use a disposable server, never a normal server pointed at your own workspace
root or Downloads:

```sh
# Run in zsh from this feature worktree.
source scripts/wt.sh
ORI_DEMO_NO_CODEX=1 wt demo 8947
```

In another terminal:

```sh
./scripts/e2e.sh --port 8947 tests/file-janitor.spec.ts -- --workers=1 -g 'next action follows'
./scripts/e2e.sh --port 8947 tests/file-janitor.a11y.spec.ts tests/workspace-detail.a11y.spec.js -- --workers=1
```

The filing journey uses synthetic temporary files and performs an explicit scan,
partial apply and Undo. It also checks that navigation performs no operations.
Layout tests cover Map/Overview, both themes, 320/390/768/1280px, long ticket names,
keyboard focus and zoom-equivalent reflow. HQ designation and queued/long task
states in those tests are labelled display/response fixtures, not live agent or
brief execution. The example-plugin regression installs only into demo storage.

These checks are not native folder-picker, VoiceOver, or live-user-folder
certification. Backup recommendations and their return/dismissal flow are a
separate feature.
