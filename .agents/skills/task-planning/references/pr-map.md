# Saving a PR map

Part of the [task-planning skill](../SKILL.md), which says when to read this file.

## Part 3: PR map

Save a PR map only when a person has agreed a plan of two or more PRs and asks
to keep it or to have it planned formally. The plan usually comes from a
workshop, which stays read-only: it proposes the map in the conversation, and
saving it is this skill's step.

Before proposing a map, apply [the grouping rule](../SKILL.md#commits-prs-and-epics).
If one reviewable PR suffices, explain why and propose its commit groups instead
of a map. For multiple PRs, explain each split before recommending delivery.
Check **Needs** and **Touches** together before naming PRs that can run in
parallel. For each proposed merge that blocks the next PR, name the review,
rollout or rollback decision that justifies the wait. Fold steps without
such a decision into commit groups. Preserve already approved maps.

For every proposed map, include **Recommended delivery: Standard** or
**Recommended delivery: Epic**. Explain the choice in one sentence: what would
still be useful or what would be incomplete if work stopped after an intermediate
PR? State who reviews and merges the work:

- **Standard** if every PR is useful, verifiable and safe to ship even if the
  rest never land. A person reviews and merges each PR into `dev`.
- **Epic** if the changes must ship together or the person wants one combined
  review. GitHub merges each PR into `epic/<name>` after required checks pass;
  a person reviews and merges the whole feature into `dev`.

Present the map and its delivery strategy together and wait for one `Go`
before saving. If the person already approved both, for example in a workshop,
don't ask again. Save their choice even if it differs from your recommendation.
Omit the mark for Standard. Use the `Lands on:` line below only for an approved Epic.

Save it as `tasks/map-<name>.md` in the `ori-agent-dev` worktree and nowhere
else. It is not copied into feature worktrees, so there is one copy to read and
to correct. `tasks/` is not in Git, so never save over another map of that name:
the old one cannot be brought back. A map cannot be named `go` or `next`: `go`
is a word of the command, and `next` stays reserved, though there is no
`wt map next`.

Saving a map starts nothing. Each PR is still planned, started and opened as its
own feature: one at a time, or with `wt map go <name>`, which a person runs to
plan and start the PRs that are free. At most three PRs of a map are under way
at once; the person runs it again for the rest. The agreed map, and the yes to
that command's one question, are then the `Go` for each task list. Tell the
person so when you present a map, and also when you save one they agreed before,
such as in a workshop: nobody shows them the lists, and what an entry leaves
open, a planner decides or stops on (_Map planning mode_).

A person's merge moves the map. When they finish a merged PR of a map with
`wt done`, it says which PR of which map merged, what that freed, and which open
or building PRs of the map are now behind it over a file both list in
**Touches**. Then it asks once. Yes brings the dev checkout up to date when it
safely can, and asks the builder of each PR that is behind to catch up
(_Map catch-up_). Then it plans and starts what was freed, as `wt map go <name>`
does. No, or no terminal, changes nothing and prints `wt map go <name>`. After a
merge finished any other way, `wt map go <name>` does the same by hand. Nothing
moves a map without one of those commands, and the merge itself stays a
person's. A map that lands on its own branch is the one exception: there GitHub
merges each PR into the epic, and the command moves the map while it runs
(below).

`wt map <name>` works out where each PR stands, so never write progress into the
map. The answer to a planner that stopped is not progress: it belongs in the
PR's entry.

Every PR in a map is an Ori PR, into `dev` or, in a map that lands on its own
branch, into that map's epic. Work that merges in another repository gets no
section, because its merge would never show. Name it in the
note after **Needs** of the PR that waits for it, and say there when it is done.
A PR that itself needs work in another repository is planned by hand: a planner
of `wt map go` stops on it.

Follow this example. It is the fixture both repositories test against
(`internal/workspaceplan/testdata/devtools-pr-map.md`), so change the two
together:

```markdown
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
```

`wt map` reads four lines of each PR and refuses a map that gets one wrong, so
their wording is part of the shape. Keep each on one line, however long:

- The heading, `## PR <n>. <title>`, with each number used once. Number the PRs
  in the order they should land. A near miss such as `## PR 2: <title>` is
  refused. Sections with any other heading, and prose outside the PR sections,
  are for people and are not read, except a line that starts like the mark of a
  map that lands on its own branch (below).
- `Feature: ` and the slug in backticks, directly under the heading with nothing
  after it, and unique in the map. It is the name the PR is later planned,
  started and opened under, and the only thing that ties the PR to its progress,
  so the two must stay the same. A PR planned from an Issue takes the Issue's
  name, `<number>-<slug>`: put that name in the map when you plan it. The slug
  and the map's `<name>` are lower-case letters, digits and hyphens, start with a
  letter or digit, and have at most 80 characters.
- `- **Needs:** ` and `nothing`, or the PRs that must merge first as `PR <n>`
  separated by commas, then a full stop. The full stop is required: it shows the
  list was not cut off. Anything after that full stop is a note for people. A PR
  needs only lower-numbered PRs of the same map, so something is always free to
  start or already under way. To add an earlier PR later, renumber the headings
  and every **Needs** line together. Progress follows the feature, not the
  number, but **Needs** follows the number: a line left behind names the wrong PR
  and is not refused.
- `- **Touches:** ` and `nothing shared`, or repository paths in backticks
  separated by commas, with nothing after them, not even a full stop. List the
  files where this PR and another in the map both do real work. Paths compare
  exactly: a folder or a pattern matches nothing.

**You get**, **In**, **Out** and **Check** carry the workshop's outcome, scope
and acceptance check. They are for people and for whoever plans that PR.

Say why above the first PR section. After the line that says when the map was
agreed and where its PRs merge, write one paragraph that begins `Why:`. It gives
the problem the work answers and what is true once the whole map has landed, in
the person's own words where the workshop has them. Write it for a reader who
was not in the workshop: `tasks/` is not in Git, so months later it is the only
record of what was wanted. If you do not know why, ask before you save; never
make a reason up.

A map that lands on its own branch is reviewed against those words. Its final PR
quotes the map as it stood when that PR opened: everything above the first PR
section without the mark, and each PR's **You get** and **Check** beside its
pull request. A map edited during the run is quoted as edited. So write each of
the two as one bullet, `- **You get:** ` and `- **Check:** `, and write
**Check** as what the person does and sees when they review the map. The final
PR is on GitHub, as public as the repository: put nothing above the first PR
section or in those two bullets that must stay on this Mac. `wt map` refuses
nothing over these words: a map without them has a final PR that says less.

The final PR also repeats how to try each PR. Under each PR stand the words of
the `## Start` and `## Try on this Mac` sections of that PR's description, with
its `## Second read` folded below them. Nobody reads a PR that merges into the
epic by itself, so the final PR is where a person follows those steps (_PR body
and manual test guide_).

A PR waits while one it needs has not merged. Otherwise it is held while a PR
that touches the same file has a lower number and has not merged, or has any
number and is already open or being built. Otherwise it is free to start.
Between two PRs that have not started, only the lower number holds the other,
even when the higher one already has a task list.

`wt map go` never starts the same feature twice, even after its branch is gone,
and never takes up a feature again whose planning file and branch are both gone.
To have such a PR done again, give it a new `Feature: ` name in the map. A
stopped PR keeps its name: remove the `Stopped: ` line, not the file.

A map can land on its own branch. Use it for work a person wants to review as
one. GitHub merges the map's PRs into the epic, and a person merges the epic
into `dev`. Mark the map with the line ``Lands on: `epic/<name>` `` on a line of
its own, before the first PR section, where `<name>` is the map's own name, as
in `tasks/map-<name>.md`. `wt map` reads that line too: a near miss, or another
name, refuses the map. It reads every line of the map that starts with
`Lands on`, in any case, even after list, quote, heading, emphasis or code
marks, so begin no other line with those words. A map without such a line lands on `dev`, and
nothing above changes for it. Mark a map before any of its PRs starts: `wt map` refuses a
marked map with a PR that is open into `dev` or has merged there, and names that
PR. This example is the map `reading-list` and the fixture
both repositories test against
(`internal/workspaceplan/testdata/devtools-pr-map-epic.md`), so change the two
together:

```markdown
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
```

For a marked map, the one yes to `wt map go <name>` covers every PR its preview
shows, and the command stays in the foreground until the final PR is open. A PR
added to the map after the yes waits for a new run, with its own yes:

- It creates `epic/<name>` from `dev` the first time, and keeps a checkout of
  the epic that nobody works in, where planners read the code. An epic deleted
  under an open map is never created again: the map waits until a person
  recreates it.
- Each PR is planned against the epic, cut from it and opened into it. `wt pr`
  arms GitHub's auto-merge on it as a squash, and only when GitHub's rules for
  the epic make it wait for the required checks. A PR of a marked map is never
  cut from `dev` or opened into it.
- When a PR merges into the epic, the command finishes it as `wt done` would,
  asks the PRs now behind it to catch up (_Map catch-up_), and plans and starts
  what was freed. With the [batching companion](../../../../docs/devtools.md#marked-map-synchronization),
  it defers `dev` until all children merge, except for a blocking dependency a
  person identifies by child and commit or a confirmed integration conflict.
  It takes in `dev` through a PR of its own into the epic, and arms auto-merge
  on that PR as a merge commit, never a squash, under the same rule. Nobody
  merges or pushes into the epic directly.
  Keep an open sync; a conflict or a manually closed, still-needed sync needs a
  person. Older controllers may sync after each child. Don't switch controllers
  mid-map.
- With [selective retries](../../../../docs/CI_TRIAGE.md#marked-map-retry-evidence),
  the command retries failed jobs once per head only for confirmed transient
  infrastructure failures and their dependent checks. Code failures go straight
  to the builder. It asks at most once per head (_Map checks failed_). Uncertain
  results or an unavailable builder need a person.
- The first confirmed pass that sees all children merged records the `dev`
  commit once. Resume with that same target even if `dev` advances. Skip the
  sync if the epic already contains it. Only once the epic contains the target
  does the command open one PR from the epic into `dev`, which names each PR of
  the map and quotes what the map said it was for (above). Nothing arms it:
  a person reviews the whole map there and merges it
  with a merge commit, never a squash, so each PR of the map stays one commit on
  `dev`.

Ctrl-C ends the wait, and the same command goes on from there. The map moves
only while the command runs.
