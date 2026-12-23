# PR map: a reading list people can share

Agreed on 2026-01-15. The PRs merge into `epic/reading-list`, and a person merges that into `dev` once all of them are in.

Lands on: `epic/reading-list`

Why: pages worth reading later get lost in open tabs and old messages. Once the map has landed, a page is saved with one press and the list can be shown to someone else.

## PR 1. Save a page to a reading list
Feature: `reading-list-save`

- **You get:** a Save button on every page, and one list of what you saved.
- **In:** saving, removing, and the empty list.
- **Out:** sharing.
- **Check:** save two pages, remove one and restart. One page is still listed.
- **Needs:** nothing.
- **Touches:** `internal/readinglist/store.go`

## PR 2. Share a list by link
Feature: `reading-list-share`

- **You get:** a link that shows your list to someone else.
- **In:** making the link and turning it off.
- **Out:** editing someone else's list.
- **Check:** open the link in a second browser, turn it off and reload. The list is gone.
- **Needs:** PR 1.
- **Touches:** `internal/readinglist/store.go`, `internal/readinglist/routes.go`
