# Where to act in a workspace

Map and Overview no longer show a **Next action** card. Use **Tickets** for work that needs attention, the assistant for a saved message, and the relevant station for a folder or file decision. [Workspace navigation](workspace-navigation.md) lists the workspace controls. Home’s [workspace updates](architecture/workspace-updates.md) are unchanged.

## Downloads

On a Mac, when a linked Downloads folder has a finished report, its Map station and its row in Files show how many loose files are asking where to go. Select the station to see the names and destination choices. This also works after the report was closed: **3 new files** opens those files, not a generic folder view. With nothing asking, a waiting report still opens; otherwise the station opens Files as usual.

Opening the report reads names and available places; it does not ask the lead or move anything. Choosing a place opens the existing review in Files with the current selection. Only **Move** changes the originals. The report’s **Undo in Files** takes you to the receipt; only **Undo** restores them. Counts refresh on entry, a report read, or a Files move/undo, not on a timer. See [Review selected downloads](testing/split-view-folder-suggestions.md) for a disposable demo.

## Filing and messages

The Filing station on Map and the Filing summary in Overview open the existing console. Opening either does not authorize folder access, start a scan, file anything, or send files to Trash. The console owns consent, selection, receipts and Undo. A folder manager can also offer to build a Filing station from its saved report.

A saved lead welcome stays unread until the message is actually shown. Opening a file review does not mark a message seen; opening a conversation does not clear pending files. Home’s **New message** and file-review links still lead to their respective destinations.
