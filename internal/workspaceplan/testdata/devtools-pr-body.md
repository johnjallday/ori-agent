## Second read

Ran once, by a fresh subagent given the diff against `epic/reading-list` and the task list. 2 findings.

1. **Fixed.** Saving the same page twice listed it twice. The list now keeps one entry for each address (`TestSaveKeepsOneEntryForEachPage`).
2. **Open.** A page saved while the list is open in a second window shows there only after a reload. That window is not part of this PR.

Real files: the change touches none.

## Start

Empty
The reading list needs no assistant.

## Try on this Mac

1. Open any page and press **Save**. The button reads **Saved**, and the page is first in **Reading list**.
2. Save a second page, then remove the first. One page is listed.
3. Stop the branch and start it again. The same page is still listed.
4. Press **Save** twice on one page. It is listed once.

Not reachable by hand: a save that fails halfway. `TestSaveLeavesNoHalfEntry` covers it.

## What changed

A Save button on every page, and one list of what you saved.

## Checks

- `go test ./internal/readinglist`: passed, 14 tests.
- `wt pr`: full `make ci-local`, all gates passed.
