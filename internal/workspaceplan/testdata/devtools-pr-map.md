# PR map: a reading list people can share

Agreed on 2026-01-15. Each PR merges into `dev` on its own.

Why: pages worth reading later get lost in open tabs and old messages. Once the map has landed, a page is saved with one press, the list can be shown to someone else, and a weekly message names what is still unread.

## PR 1. Save a page to a reading list
Feature: `reading-list-save`

- **You get:** a Save button on every page, and one list of what you saved.
- **In:** saving, removing, and the empty list.
- **Out:** sharing and import.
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

## PR 3. Import a list from a file
Feature: `reading-list-import`

- **You get:** the pages in a bookmarks file, added to your list.
- **In:** one file at a time, with duplicates skipped.
- **Out:** importing from another service.
- **Check:** import the same file twice. Every page is listed once.
- **Needs:** PR 1.
- **Touches:** `internal/readinglist/routes.go`

## PR 4. A weekly digest of unread pages
Feature: `reading-list-digest`

- **You get:** one message a week naming what you have not read.
- **In:** the schedule and turning it off.
- **Out:** choosing the day.
- **Check:** ask for the digest now. It names only unread pages.
- **Needs:** PR 2, PR 3. Also a mail account on the test Mac, which no PR can add.
- **Touches:** nothing shared

## Order

1. PR 1 first. PR 2 and PR 3 both need it.
2. PR 2, then PR 3. They change the same routes file.
3. PR 4 last.
