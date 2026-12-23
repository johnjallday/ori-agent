---
name: task-planning
description: Create Ori PRDs and implementation task lists, save an agreed multi-PR map, or execute an approved checklist through its pull-request gate. Use when asked for a PRD, specification, task breakdown, implementation plan, or a saved PR map, or when continuing a tasks-*.md checklist.
---

# Task Planning

This is the canonical planning protocol for every agent harness used in this
repository. Do not copy these rules into `AGENTS.md`, bootstrap prompts, or
starter checklists; those surfaces should link here and carry only run-specific
state.

PRDs, task lists and PR maps are all opt-in:

- A **PRD** is useful when the team does not yet know exactly what to build. Its
  most valuable output is the clarification round.
- A **task list** is useful when agreed work spans several files or surfaces and
  a builder needs its scope, boundaries, and acceptance demo written down. It
  states outcomes and constraints, not steps.
- A **PR map** is useful when a person has agreed a plan that takes several PRs
  and the order between them has to outlive the conversation.
- Work whose shape is already agreed, and that fits one PR, skips all three and
  starts in an isolated worktree.

Implementation always happens in its own worktree, never in the shared
`ori-agent-dev` planning worktree.

## Operating modes

Determine the mode from the instruction that invoked this skill.

### Planning-only mode

`wt plan --issue <N>` launches this mode. Read the Issue snapshot named by the
bootstrap prompt and write the requested planning artifacts in
`ori-agent-dev/tasks/`. Never implement, create a branch, create a worktree, or
run `wt start`. Stop after the approved task list is saved; a person or a
separate handoff action starts implementation.

### Map planning mode

`wt map go <name>` launches this mode for one PR of a saved PR map (_Part 3: PR
map_). The bootstrap prompt names the map file, the PR number and the feature.
Write the task list for that one PR, and nothing else.

The person agreed the map and confirmed this run, and that is the `Go` for this
task list: do not present it or wait for approval. Nobody is there to answer, so
ask nothing. A choice the builder can make from the code is not a question;
write it as `Settle first` or leave it to the builder.

1. Find the PR's entry by its feature, not by its number: the map may have been
   renumbered since the launch. Read it, the rest of the map for what its other
   PRs own, and the code as it is now. The entry says what was agreed; the code
   says whether it still fits. The code is in `ori-agent-dev`. A map that lands
   on its own branch is the exception: read the code in the checkout of its
   epic that your prompt names, which holds the PRs of the map that have
   merged. Write nothing there.
2. Write `tasks/tasks-<feature>.md`, under the entry's feature name, by the
   rules of _Part 2: Task list_. **You get** and **In** give the outcomes,
   **Out** the non-goals, and **Check** the acceptance demo. There is no PRD and
   no Issue. Name the configured primary as the `Implementation agent` unless
   the entry names another, and never `worktree-only`. Do not edit the map.
   In a map that lands on its own branch, the opening paragraph says the PR goes
   into `epic/<name>`, not `dev`. The merge's checkbox line reads
   `Merge: GitHub squash-merges the open PR into epic/<name> once its required checks pass`,
   and the line under it says that `wt map go` finishes it, or a person runs
   `wt done <feature>`, and that it is not an agent step. Keep "squash-merges"
   and "open PR" on the checkbox line: those words keep an unattended agent from
   taking the merge as its own.
3. A starter with the `ori-devflow: planning-starter` marker is already in that
   file. Keep the marker and the `PR map:` line in every draft you save.
4. Read the file again right before every save. When it is gone, has no marker,
   or differs from what you last read or saved, somebody else has taken it over:
   save nothing and end. `tasks/` is not in Git, so their list could not be
   brought back.
5. Make the save that removes the marker complete, and the last thing you do: the
   builder starts from the file as soon as the marker is gone, and later edits
   never reach it. No line of the final list begins with `Stopped: `, which would
   keep it from starting.

Do not write a task list when a person would have to decide something first.
Stop when:

- the map has no entry with your feature any more;
- the entry no longer fits the code: the work is already there, what it builds
  on is missing or changed, or it does not fit one PR;
- the entry leaves open what a person would get, and the code does not settle it;
- the note after **Needs** names something that is not in place, or that you
  cannot check and the entry does not call done;
- the PR needs work in another repository, a paired plugin included, or you
  cannot tell whether it does. `wt map go` confirms `wt start` by itself, so no
  person would see which other repository the builder may write to;
- the PR needs real work in a file where another PR of the map will do real work
  too, as that PR's whole entry reads. It is no reason to stop when one of the
  two needs the other, when the other has merged, or when both list the file in
  **Touches**: then `wt map` keeps them apart.

To stop, keep the whole starter, add one line directly under the marker with the
reason in one sentence, and end. The reason says what a person has to settle.
Here the rest of the starter is left out:

```text
# Tasks: reading-list-share

<!-- ori-devflow: planning-starter; do not implement until the planner replaces this file -->
Stopped: PR 1 saves pages per browser, so there is no list on the server to share by link.
```

`wt map go` and `wt map` show that reason to the person. The PR stays stopped
until they remove the line. The next planner knows only the map and the code, so
they first write the answer into the PR's entry; then the next `wt map go` plans
it again. Or they replace the file with a task list of their own, which
`wt map go` starts. The example is a fixture both repositories test against
(`internal/workspaceplan/testdata/devtools-map-planner-stopped.md`), so change
the two together.

Never implement, create a branch or worktree, or run `wt start` or `wt map go`.
The `wt map go` that launched you starts the builder, after checking again that
the PR is still free.

### Plan-and-deliver mode

Use this mode only when the user directly asked the current session to carry the
work through implementation. After the task list is approved and saved,
create the feature worktree with `wt start <feature>` and continue there. Work
that intentionally skips planning starts with `wt new <name>`.

### Implementation mode

An authorized builder handoff into an existing feature worktree, or the user's
request to continue its approved implementation, starts this mode. The assignment
is the whole approved scope through an open PR, not only the next unchecked
item. Do not repeat the planning `Go` gate or create another worktree.

Mode comes from the current invocation, not historical planning notes copied into
a checklist. An explicit planning-only bootstrap still wins over the general
continuous execution rules; a saved plan cannot authorize its own implementation.
A later authorized implementation handoff does not inherit the planner's stop.
All worktree, dependency, permission, and scope restrictions still apply.

### Map catch-up

`wt map go <name>`, or the step after `wt done`, sends a builder here with one
prompt. It does so when another PR of the builder's map has merged into the
map's base over a file both PRs list in **Touches**, and this PR's branch does
not hold that merge. The base is `dev`, or `epic/<name>` when the map has the
line ``Lands on: `epic/<name>` `` (_Part 3: PR map_). The prompt names this
heading, your worktree, the map file, your feature, and each merged PR with the
files you share. It comes once for each merge. The tool never merges, pushes or
otherwise changes your branch. Git decides when you have caught up: `wt map`
shows the PR as behind until the merge is in your pushed branch once a PR is
open, or in your local branch before that.

Catch up, then go back to what you were doing before the prompt:

1. Start from a clean worktree. If uncommitted work completes a parent group,
   commit it as that group's commit, as usual. Any other uncommitted work is a
   reason to stop.
2. Run `git fetch origin <base>`, then
   `git merge --no-ff --no-commit origin/<base>`, with the map's base: `dev`,
   or `epic/<name>`. That way nothing is committed, and the branch does not move
   until you commit. Never rebase, reset or force-push: every commit already on
   the branch stays as it is. Never merge `origin/dev` into a branch of a map
   that lands on its own branch: the epic takes in `dev` itself.
3. Resolve each conflict so that both the merged PR's change and your feature
   hold. For what the merged PR meant, read its entry in the map and its diff.
4. Rerun the checks for the files your branch changes and for every file a
   conflict touched (_Validation cadence_). Fix what the merge broke inside the
   merge itself.
5. Commit the merge. When a PR is open for the branch, push it with
   `git push origin HEAD`, which pushes this branch to its own name only. A
   branch with no PR yet stays local: `wt pr` pushes it later and runs the full
   gate.
6. Add a findings entry: the merged PRs, each conflict and how you resolved
   it, and the checks you ran with their counts. If the PR body draft or the
   manual test guide in `tasks/` no longer describes the branch, update the
   draft and say so in your reply. Do not edit the open PR on GitHub: a person
   may have changed it there.

Stop in any of these cases:

- the worktree holds uncommitted work that does not complete a group;
- resolving a conflict would change what your feature or the merged PR does;
- you cannot make the checks pass;
- the push is refused.

To stop before the merge is committed, run `git merge --abort`, so the branch
is as it was. A merge that was committed before a refused push stays as it is,
unpushed. Then say in one sentence, in your reply and in the findings log, what
a person has to settle. The PR stays behind, so `wt map` keeps showing it, and
nothing asks you again. Do not edit the map, and do not run `wt map go`,
`wt start` or `wt done`.

### Map checks failed

`wt map go <name>` sends a builder here with one prompt, only in a map that
lands on its own branch. It does so when a required check failed on the
builder's open PR into `epic/<name>`, and either the command reran the failed
jobs once and they failed again on the same commit, or GitHub would not rerun
them. The prompt says which, and names this heading, your
worktree, the map file, your feature, the pull request and the failed checks.
It comes at most once for each commit at the head of your branch. Auto-merge
stays armed: when the checks pass on a commit you push, GitHub merges the PR,
and the map goes on.

Fix it, then go back to what you were doing before the prompt:

1. Start from a clean worktree, as in _Map catch-up_.
2. Read the failed jobs, for example with `gh run view <run> --log-failed`,
   and find what failed and why.
3. Fix it inside the PR's scope, and rerun the checks for the files you
   changed (_Validation cadence_).
4. Commit the fix and push it with `git push origin HEAD`, which pushes this
   branch to its own name only.
5. Add a findings entry: the failed checks, the cause, the fix, and the checks
   you ran with their counts.

Never weaken or skip a check to get past it: do not change a workflow, skip or
delete a test, or loosen an assertion or a time limit. Never rebase, reset or
force-push. Do not rerun jobs, turn auto-merge on or off, merge, or edit the
open PR on GitHub: those belong to the command and to a person.

Stop in any of these cases:

- the worktree holds uncommitted work that does not complete a group;
- the failure lies outside your change, such as a flaky test, a runner that
  never started, or a failure the epic already had;
- the fix would change what your feature does, or reach outside the PR's scope;
- you cannot make the checks pass;
- the push is refused.

To stop, push nothing, and say in one sentence, in your reply and in the
findings log, what a person has to settle. The map waits at your PR for a
person, and nothing asks you again about the same commit. Do not edit the map,
and do not run `wt map go`, `wt start`, `wt pr` or `wt done`.

## Part 1: PRD

Generate a PRD only when explicitly requested or when an Issue is routed as
`size:prd`.

1. Read the request and available repository evidence.
2. Ask only the 3–5 most important questions whose answers cannot reasonably be
   inferred. Ask about the problem, user outcome, scope boundaries, and success
   criteria—not implementation trivia.
3. Number questions and letter suggested answers so the user can reply with
   `1A, 2C`. Free-form answers remain valid.
4. Wait for the answers.
5. Write `tasks/prd-<feature>.md`.
6. Do not implement from the PRD.

Use this structure:

1. Introduction / overview
2. Goals
3. User stories
4. Numbered functional requirements
5. Non-goals / out of scope
6. Design considerations, when relevant
7. Technical constraints and integrations, when relevant
8. Success metrics
9. Open questions

Write for a junior developer: explicit, testable, and free of unexplained
jargon.

## Part 2: Task list

Generate a task list only when explicitly requested or when a `wt plan` or
`wt map go` starter requests one. Approved Ori Plans are exported by compiled
application code, not by invoking this skill a second time.

A task list records what a builder cannot read off the code: the outcome of each
parent group, the boundaries it must respect, the demo that proves the feature,
and who owns what. It does not prescribe steps, files, or test commands. The
builder reads the code at build time, when more is known than at planning time,
and chooses the steps. The _Standing steps_ and the gates in this skill apply to
every feature, so a task list does not repeat them.

### Planning gate

1. Read the requirements, PRD, approved Ori Plan, and relevant repository
   evidence.
2. Identify uncertainty hotspots, external or live-system questions, shared-file
   contention, and genuinely independent work. Assess companion dependencies
   below, including whether local plugins need changes.
3. Write the task list in the shape below: the scope and non-goals, the parent
   groups (usually three to five), the acceptance demo, and dependencies and
   ownership. Prefer thin end-to-end outcomes over architecture layers.
4. Add a recommended model chip to every implementation parent group, and name
   the builder model the chips imply (see _The builder model_).
5. Present the task list, with the companion decision and its evidence, and
   wait for `Go`. When the file began as a planning starter, a draft saved for
   review before `Go` keeps its `ori-devflow: planning-starter` marker so
   `wt start` still refuses it. In _Map planning mode_ the `Go` came with the
   map, so skip this step.
6. After `Go`, save the approved task list as `tasks/tasks-<feature>.md`. The
   final file must not contain `ori-devflow: planning-starter`. There is no
   separate outline file and no expansion step: the approved parent groups are
   the task list. Add sub-tasks only under _When to add sub-tasks_.

This is the first of two planned pauses. In planning-only mode, do not ask
for an implementation-agent choice: the later handoff owns that decision. In a
direct plan-and-deliver session, honor any agent choice the user supplied;
otherwise use the repository's configured primary agent.

### Shape

```markdown
# <Feature name>

One paragraph: what ships and for whom, delivered as one PR to `dev`; what it
builds on; and what it is not (the non-goals a builder would otherwise drift
into).

Implementation agent: `[claude, codex, pi, or worktree-only]`
Implementation model: `[opus or sonnet; see The builder model]`

Follow `.agents/skills/task-planning/SKILL.md` for operating mode, continuous
execution, standing steps, dependency preflight, and PR readiness. The current
authorized handoff supplies the mode; this document defines scope, not
permission to start. The builder chooses the steps. Tick a group when it is
committed; record decisions, real test counts, and evidence paths in
`tasks/findings-<feature>.md`.

## Tasks

- [ ] 1.0 First vertical outcome `Model: opus`
  What a person can do, or what is true, when this group lands. Boundaries:
  what must keep working, the shortcut not to take, the states that must be
  handled. Settle first: the unknown that governs the rest, if there is one.
- [ ] 2.0 Next vertical outcome `Model: sonnet`
  Outcome, boundaries, states.
- [ ] 3.0 Verify the journey and open a PR `Model: sonnet`
  The journeys, layouts, and regressions this feature needs beyond the
  standing delivery steps. Ends when the PR is open: verify the gate, then
  open the PR with `wt pr`.
- [ ] 4.0 Merge: a person reviews the open PR and squash-merges it to `dev`
  Then `wt done <feature>`. Not an agent step.

## Acceptance demo

The one journey that proves the feature in the real UI or API: the starting
state, the actions, what must be true at the end, and the refusal or no-action
path that must also hold.

## Dependencies and ownership

- Companion dependencies: `[required / not required / unresolved]` — `[evidence and reason]`
- Ownership: `[what the integration owner must keep; file-disjoint work that can be prepared independently, or none]`
- Deep-model hotspots: `[specific unresolved decisions, or none]`
- Entry points: `[only where the obvious place is wrong or the owner is not discoverable, or none]`
```

The devtools read specific lines of this file, so their wording is part of the
shape:

- **`Implementation agent` and `Implementation model`** each start their own
  line, with the value in backticks and nothing after it. `wt start` and a
  remote Start launch the builder on that model; the Away dispatcher requires
  both lines. Write the agent as exactly `claude`, `codex`, or `pi` (the
  configured primary unless the user chose another), or `worktree-only` with no
  model line when no agent should start.
- **Each checkbox line** carries only the group's title and model chip.
  Progress displays and handoff previews show that line, and the devtools
  classify it to decide what an unattended agent may continue with. The text
  under it is for the builder and is not classified.
- **The last agent group's title says `open a PR`, and the merge line keeps its
  sentence on the checkbox line.** Those words are what stop an unattended
  agent before the PR and the merge. A title that names a demo, a sign-off or
  approval, a credential, a release, or a deploy is treated as a person's too,
  so keep those words out of the title of a group the builder should do.
- **A task list queued for the Away dispatcher** adds a `## Relevant Files`
  section listing the paths it expects to change. The dispatcher's overlap
  check reads only that section, and a plan without one is never blocked by it.

### Writing a parent group

Each group is a thin end-to-end outcome a person can see or verify: a narrow
real path through the necessary layers, not "all backend" followed by "all
frontend." Order groups for the fastest honest feedback. The text under a group
says:

- **Outcome:** what a person can do, or what is true, when the group lands.
- **Boundaries:** the invariants and "do not" lines the code will not tell a
  builder: behavior that must keep working, an authority that must not be
  loosened, the tempting shortcut that is wrong, the store or engine to reuse
  instead of building a second one.
- **States:** the empty, failure, read-only, partial, and replayed cases that
  must be handled, when the outcome does not already imply them.
- **Settle first:** an unknown whose answer governs later work. Consolidate
  related external or live-system unknowns into one early findings-first spike
  and name the groups that depend on it.

Leave out ordered implementation steps, file lists, test names and commands,
commit messages, and every standing step. When a PRD exists, cite its
requirement numbers instead of restating them. Test each line by asking whether
a capable builder reading the code would get it wrong, or could not know it,
without the line; delete the lines that fail. A task list for one PR usually
fits on one screen. One that runs much longer is prescribing steps.

### Standing steps

These apply to every feature and are not written into its task list.

- **Every implementation group:** focused tests alongside the behavior; one
  validation checkpoint for the affected checks (_Validation cadence_); a
  changed-path demo when the group is user-visible (_Demo checkpoints_); one
  conventional commit; then tick the group and add its findings entry
  (_Findings log_).
- **The delivery group:** the acceptance demo and complete user journeys; the
  permission sweep; the _Second read_ of the committed branch and the fixes it
  calls for; the manual test guide and PR body (_PR body and manual test
  guide_). Complete the _PR readiness gate_ and use `wt pr` for delivery.
- **After the PR is open:** the merge and `wt done <feature>` belong to a
  person. Their group stays unchecked.

### When to add sub-tasks

Sub-tasks are the exception. Add ordered sub-tasks under a group only when the
order of steps is itself a requirement:

- A companion is `required`: the order across repositories is part of the
  _Cross-repository contract_.
- The work is an epic: several PRs or sessions on one long-lived branch need
  shared, resumable state.
- The sequence is the risk: a data migration, a staged permission change, or a
  rollout with a compatibility window.
- The user asks for a detailed checklist.

Expand only the groups that need it. A sub-task is an ordered outcome with its
dependencies named. It is still not a file-level instruction and still omits
the standing steps. Put a model override on a sub-task only when deep reasoning
or mechanical work is localized there.

A checklist in the older detailed shape, with explicit `Validate:`, `Demo:`,
`Commit:`, and delivery sub-tasks, or one exported from an approved Ori Plan,
stays valid: follow its items as written.

Keep the task list reusable by a later builder. Planning history may record
approval and preparation facts, but must not address the future reader with
session-specific commands such as "this session stops after saving." Those
instructions belong to the planning invocation, not the implementation scope.
Name group dependencies explicitly; a blocked companion task must not become
an accidental prerequisite for otherwise independent host work.

## Part 3: PR map

Save a PR map only when a person has agreed a plan of two or more PRs and asks
to keep it or to have it planned formally. The plan usually comes from a
workshop, which stays read-only: it proposes the map in the conversation, and
saving it is this skill's step.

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
  asks the PRs now behind it to catch up (_Map catch-up_), takes in `dev`, and
  plans and starts what was freed. It takes in `dev` through a PR of its own
  into the epic, and arms auto-merge on that PR as a merge commit, never a
  squash, under the same rule. Nobody merges or pushes into the epic directly.
- When a required check fails, it reruns the failed jobs once. If they fail
  again on the same commit, it asks the builder once (_Map checks failed_). Then
  the map waits at that PR for a person.
- Once every PR has merged into the epic, it opens one PR from the epic into
  `dev`, which names each PR of the map and quotes what the map said it was for
  (above). Nothing arms it: a person reviews the whole map there and merges it
  with a merge commit, never a squash, so each PR of the map stays one commit on
  `dev`.

Ctrl-C ends the wait, and the same command goes on from there. The map moves
only while the command runs.

## Companion dependency assessment

Every task list generated through this skill must explicitly assess changes
outside the Ori repository, including local plugins, shared SDKs, and separately
shipped integrations. Use `required`, `not required`, or `unresolved`, with evidence.
A REAPER-related feature does not automatically require a REAPER plugin update:
host-only behavior can be `not required`, while a plugin-owned blueprint,
manifest, prompt, or runtime contract may require coordinated changes. Missing
source or unavailable evidence means `unresolved`, not `not required`.

`not required` is the one `Companion dependencies` line under `Dependencies and
ownership`, with its evidence. For each required or unresolved companion, add a
`## Companion Dependencies` section to the task list and record:

- **Source identity:** canonical repository, observed checkout path and exact
  base revision, and applicable repository guidance. Distinguish editable source
  from installed checkouts, generated copies, and published/reviewed pins; record
  their versions separately when relevant. Do not pick a repository by folder
  name alone. Mark facts not inspected as unverified.
- **Change scope:** affected files/contracts, plugin/blueprint/schema versions,
  host-feature compatibility, and why a host-only change is insufficient. For
  unresolved scope, add an early bounded `Settle first` spike and name the
  groups it must settle before implementation.
- **Owner and preparation:** companion implementation owner, separately isolated
  worktree/branch and preparation status (`not prepared` until verified), and
  who will arrange its authorized handoff. A proposed path is not a prepared
  worktree; a source seen during planning may not exist in the Ori feature
  worktree. Planning never creates either worktree.
- **Validation:** companion tests and the host-plus-candidate integration path,
  including how disposable demo state receives the exact candidate. Check that
  staging scripts accept the isolated source rather than assuming an installed
  nested checkout exists. Local tests do not prove live-system behavior.
- **Delivery:** ordered Ori/companion commits or PRs, compatibility gates, and
  separately approved release/pin follow-up. Track source changes, local demo
  installation, and published/reviewed release verification as distinct states.
  A successful local candidate is not a production rollout.

Keep the assessment in the task list, not in a second workflow embedded in the
handoff prompt. The default remains one Ori branch/PR; a companion has its own
repository lifecycle. Neither a plan nor an Ori handoff authorizes installing
into the user's plugin store, editing installed plugin sources, publishing or
tagging a release, updating a reviewed pin, or resetting real data.

### Cross-repository contract

When the assessment marks a companion `required`, the task list carries a
`## Cross-Repository Contract` section, and the groups that depend on the
companion carry ordered sub-tasks (see _When to add sub-tasks_). The contract is
the only planning text a companion builder receives besides its own checklist,
so it must stand on its own:

- **Host features:** every new host-feature flag, where Ori declares it
  (`internal/plugin/surface_descriptor.go`), and which companion manifest
  requires it.
- **Versions:** the protocol, manifest, blueprint, program, quest, or Home
  schema versions that change, with exact before and after numbers.
- **Releases:** the version each companion will publish and the Ori reviewed
  floor (`internal/reviewedintegration/entries.go`) that follows, as separate
  tasks with their approval owner.
- **Candidate path:** the companion worktree each builder works in and the
  harness flag Ori uses to test against it before any release
  (`scripts/reaper-demo.sh --reaper-source` / `--music-source`,
  `scripts/music-home-demo.sh --source`).
- **Companion checklist:** one `tasks/tasks-<feature>.md` written into each
  companion worktree from this contract. It names only that repository's work
  and the verification Ori will run against the candidate.
- **Order:** contract, companion candidates, Ori integration against the
  candidates, companion PRs and releases, the floor bump as the last Ori commit,
  then the Ori PR.

Normally each repository gets its own builder session inside its own worktree;
a companion builder never edits Ori. For required Music Project Management or
REAPER changes, default to one paired implementation owner, the task list's
builder (Claude, Codex or Pi), **if both repositories' `AGENTS.md` and the
handoff allow paired work for that builder**. Directly below the approved task
list's `#` title put e.g. `Paired plugins: ` followed by the backticked value
`music-project-management, reaper-plugin` (or just the one required ID). Omit
this line for unresolved, host-only, or separately staffed work. `wt start`
prepares a distinct same-feature worktree in each named repo: its plan shows each
one, and after the confirmation it creates the missing ones from the plugin's
freshly fetched `origin/main` or keeps one the owner made by hand. Planning and
the builder still never create one; `wt done` offers to remove those whose plugin
PR merged. See `docs/devtools.md` (Paired plugin worktrees) for the checked
paths, the refusals, the refresh command and the one verified list every
builder receives (`builder-scope`). A directory mentioned in prose, visible in
a Claude profile, or reachable through a parent folder is not an assignment.
Keep each repo's checklist, checks, commits and PR separate even with one builder.
Only the Ori integration owner changes the contract; tell any separate companion
session which field changed so it can update its checklist. A companion candidate
becomes evidence for an Ori task once the owner has built or installed it into disposable demo state;
the published release and the reviewed floor remain later, separately approved
states.

## Implementation dependency preflight

Before initial implementation and on continuation:

1. Read the full planning artifacts before acting on the next unchecked item:
   every group's boundaries, the acceptance demo, and `Dependencies and
   ownership`, plus any `Companion Dependencies`, `Cross-Repository Contract`,
   or older `Execution Topology` section. The handoff's next-item preview shows
   only a group's title; it is not the complete scope.
2. Revalidate relevant source identity, revisions, ownership, and preparation
   from the current worktree. For older plans without an assessment, perform a
   bounded read-only assessment and record the result in the active checklist
   (or session findings when no checklist exists). Missing assessment never
   implies `not required`; no new PRD or planning approval loop is needed.
3. Keep writes inside the worktrees authorized by the handoff. For each paired
   plugin, verify the approved header, exact registered path and matching branch,
   that the handoff names it as your verified scope (`builder-scope` lists it
   `verified`), your own access to it, its `AGENTS.md`, and sole writer before
   editing (including on resume). Access depends on the builder. Claude: the
   feature-local directory grant. Codex: its own `--add-dir`, with Ori as the
   working root and the sandbox and approval policy unchanged. Pi: the handoff
   names it, and nothing enforces it, so report that scope as instruction-only.
   If any of these disagree, or the handoff keeps you to one worktree, do not
   edit there.
   All other companion work needs its own authorized owner/handoff. Do not
   create/remove worktrees to repair a missing companion when the current handoff
   forbids it, and never edit an installed
   checkout as a shortcut.
4. If required companion work is unprepared, or evidence leaves a dependency
   unresolved, report the companion, missing preparation/decision, and blocked
   task IDs. Request the separate companion handoff before dependent work;
   continue only explicitly independent in-scope steps. Revalidate the resulting
   candidate and integration evidence before checking off dependent tasks.
5. Keep source implementation, disposable local installation, and production
   release evidence separate through the final report. Do not claim the feature
   is fully activated while a required release or reviewed pin remains blocked.
6. Unless using the validated paired-owner case above, a companion builder is
   a separate session started inside that companion's
   worktree. It receives the `Cross-Repository Contract` section and its own
   checklist, not the Ori checklist or an added Ori directory, and follows that
   repository's `AGENTS.md`.

This preflight is an agent workflow, not automatic multi-repository worktree
orchestration. Normal independent work adds no human pause; a missing companion
owner, preparation, or authorization is a real execution boundary.

## Slicing and build order

- Default to vertical slices that are independently demoable.
- Front-load a single bounded spike when several groups depend on the same
  uncertain external API, hardware behavior, or architectural contract. Record
  observed findings before product implementation continues.
- Within one branch, frontend-first prototyping is allowed when UX is the
  uncertainty. Mark stub-backed checks as `Prototype demo`; wire the real path
  before the delivery demo.
- Never merge a mock-backed frontend to `dev`.
- Backend-only groups may replace a browser demo with a cheap endpoint or CLI
  exercise.

## Execution topology and delegation

This section is the default topology for every feature. A task list records
only departures from it, under `Dependencies and ownership`: file-disjoint work
that can run in parallel, a named deep-model hotspot, or a lane that does not
apply.

Adding agents is not itself a cost optimization: every separate context pays a
repository-reading and coordination tax. Optimize first by routing the smallest
uncertain unit to the right model.

1. Keep one primary integration owner for a feature branch.
2. Start the feature session on the task list's `Implementation model` and keep
   it there, whatever chips the groups carry (see _Model recommendations_). A
   mid-session model switch needs a person and re-reads the whole context
   uncached, so do not plan on one.
3. Use a short-lived subagent for a bounded research spike, test matrix, focused
   review, or other output that can return as findings without editing shared
   product files.
4. Use a persistent separate role only for a genuinely independent long-running
   workstream or repeated review responsibility.
5. Route stronger models to specific decision-bearing tasks. For a chip above
   the builder's model or a named hotspot, a findings-only subagent on that
   model settles the contract and the owner implements it. Escalate the same
   way when the same check fails twice with no new approach.
6. Allow only one active writer in a shared worktree. Delegated edits must be
   sequential and explicitly file-bounded; concurrent coding requires separate
   branches, file-disjoint ownership, independent verification, and a planned
   integration point.
7. Keep reviewers and testers diff-focused. Give them the goal, changed files,
   constraints, acceptance criteria, and expected output instead of asking them
   to rediscover the whole feature.
8. The integration owner synthesizes delegated findings and remains responsible
   for checklist updates, demos, commits, and the delivery gate. Delegation adds
   no human pause.

### Standard lanes

These lanes exist because the integration owner's context fills with output it
never reads again: screenshots, search results, and re-reads of planning
documents. Each lane returns a short result and writes its full output to
`tasks/evidence-<feature>/` or `tasks/findings-<feature>.md`.

Scratch (probe scripts, CI logs, model transcripts, fixture dumps) goes to the
session scratchpad, never `tasks/`. After the merge, `wt done` archives only the
top-level planning markdown into `tasks/archive/` and drops
`tasks/evidence-<feature>/` and everything else with the worktree, so anything
worth keeping afterwards belongs in the PR body or the findings log.

- **Demo verification:** every group demo and the acceptance demo. The lane
  drives the running demo server, captures and inspects the screenshots, and
  returns a verdict of at most 30 lines with evidence paths. Screenshots never
  enter the owner's context. The owner fixes what fails and re-runs the lane
  for the failed state.
- **Scribe:** a feature with a PRD or a detailed checklist. The scribe keeps
  the checkbox ticks, the append-only findings log, the manual test guide, and
  the PR body. The owner sends a summary of at most five lines per sub-task and
  receives the next open item back, so it never re-reads the checklist or PRD.
  Keep one scribe for the whole feature. With a plain task list the owner ticks
  the group and appends the findings entry itself: one edit per group costs
  less than a second context.
- **Exploration:** "where does this live" sweeps and file maps at the start of a
  group. Findings only, no edits.
- **Deep consult:** a chip above the builder's model, a named hotspot, or the
  same check failing twice. The owner sends one decision or one failure with
  what it has already read and ruled out; the lane reads the code on the
  stronger model and returns a contract of at most 60 lines. Read-only. The
  owner implements the contract and resumes the same consult if an invariant
  proves wrong. A consult on the builder's own model buys a fresh context and
  nothing else, so it is rarely worth one.
- **Second read:** every PR, once, before `wt pr`. A reader with a fresh
  context reads the committed diff and the task list and returns findings only
  (_Second read_). Here the fresh context is the point, so the reader runs on
  the builder's model or a stronger one.

Parent groups are never separate agents: implementation is edit-heavy and needs
the owner's accumulated context. A harness without a lane runs that step inline
and still keeps findings out of the checklist. The second read is the one step
never run inline.

## Demo checkpoints

A green test suite does not prove that a user-visible surface is reachable or
usable.

For every user-visible group, verify its new or changed path and directly
impacted behavior, not the entire feature again. Keep the complete user journeys
and browser/layout/theme matrix for delivery unless an earlier risk requires them.

The task list names one acceptance demo for the whole feature. The owner derives
each group's demo from that group's outcome and states, and runs the acceptance
demo at delivery.

1. Use a current build of the branch; rebuild when relevant inputs change.
2. Launch the isolated demo server with `wt demo` (default port 8931), or reuse
   that server only while its build, configuration, and sandbox state remain
   appropriate for the check.
3. Hand the drive to the demo-verification lane: the changed states, their
   click paths, the port, and the evidence directory. Without a lane, drive the
   changed surface yourself in the mode users actually use.
4. Capture a screenshot per expected changed state under `tasks/evidence-<feature>/`.
5. Record the verdict in the findings log and fix failures before committing.

Prefer deterministic fixtures for repeated UI checks. Exercise a real integration
early when its behavior is uncertain, and retain required live acceptance checks
at delivery; fixture evidence does not prove live behavior. Do not repeat paid
model calls or unrelated screenshots merely because a new group began.

Demos are self-checks, not extra approval pauses. Include the screenshot paths
in the final report.

## Validation cadence

Optimize for useful feedback, not checkbox count. This cadence is shared by
Claude, Codex, and Pi; harness-specific entrypoints must not define another one.

- Write focused tests alongside behavior changes. Deferring broad suite execution
  is not deferring test authoring or reducing required acceptance coverage.
- During implementation, run the smallest useful check after a coherent change,
  not mechanically after every edit or step. Batch related mechanical edits
  before checking; use a focused test or module rather than multiple whole
  packages when that gives honest feedback.
- Check risky foundations before dependent work: permissions, data writes,
  concurrency, API contracts, and uncertain external integrations. Name those
  early checks in the group's boundaries rather than discovering a broken
  assumption at delivery.
- At each implementation group boundary, run one validation checkpoint for the
  affected package/module tests, plus the changed-path demo when applicable.
  Reuse a passing result only while its relevant code, dependencies, fixtures,
  and environment are unchanged; otherwise rerun the affected checks. Do not run
  the same suite twice merely to tick a box.
- At delivery, finish broad regression, complete user journeys and the relevant
  browser/layout/theme matrix. Keep them out of routine group checkpoints
  unless coupling or an identified risk makes earlier coverage necessary.
- Run the full required `make ci-local` gate once through `wt pr`'s mandatory
  pre-push checks. The target applies the trusted PR unit policy and conditional
  README checks. Standalone `make ci-local` is optional and defaults to full
  units. Use `ORI_CI_LOCAL_PR_UNITS=0 wt pr` when full units are explicitly
  required. An earlier run never replaces delivery validation.
- Scoped checks never replace the final gate. A failed check must be resolved or
  reported as an explicit blocker, not deferred silently to claim a group passed.

## Findings log

`tasks/findings-<feature>.md` is the record of what happened. A resumed session,
the reviewer, and the PR body are all built from it. It is append-only; the task
list holds checkbox state only.

- Add one entry per group at its boundary: what changed, the evidence paths, the
  checks run with their real counts (including failures and NOT RUN), and the
  commit.
- Add an entry as soon as the builder makes a decision the task list left open,
  finds a boundary wrong, or hits a surprise a reviewer needs to know. A task
  list that does not prescribe steps leaves these decisions recorded nowhere
  else.

## Second read

Every PR a builder opens has already been read once by a second reader with a
fresh context. The person reviews by clicking through the running branch on
their own Mac, so the reader covers what a click cannot show.

**When:** after the acceptance demo and the permission sweep, with every change
committed, and before the manual test guide and PR body, which report it. It
runs once per PR.

**What the reader gets:** the branch's diff against its merge base with `dev`
(`git diff <merge-base> HEAD`, with the base's SHA in the brief) and the task
list file itself, read directly for its outcomes, boundaries and acceptance
demo. With no task list, the request as the person wrote it, or the Issue,
takes its place. The reader may read any other source in the repository to
check the diff. It does not get, and is told not to open, the builder's own
account of the work: the conversation, the findings log, the test guide and PR
body drafts, the evidence folder and commit messages. The brief says nothing
about what was built or why it is right.

**What it returns:** findings only, numbered, each with its file and line, what
is wrong and a concrete case where it goes wrong, or `0 findings`. It looks
hardest at what a click cannot reach: failure and interrupted states,
refusals, data written or lost, permissions, concurrency, tests that do not
test what they claim, and outcomes the task list requires that the diff lacks.
It ends with one line, `Real files:`, naming every move, delete or overwrite of
a person's file and every write outside the Workspace Directory (Ori's own data
directory does not count), each with whether it can be undone, or saying the
change touches none. The reader edits nothing, commits nothing and starts no
server, so the worktree keeps one writer.

**What the builder does with it:** fix each finding, with a test where a test
can show it, and check the fix with its affected tests; or list it as open with
the reason, including a finding the builder thinks is wrong. Nothing is dropped
silently, and zero is reported as zero. Fixes are committed like any other
change and get no read of their own. Any other commit made after the read,
such as a fix for a failed gate, is named in `## Second read` as unread. The
full gate still runs once, inside `wt pr`, after the fixes: the second read
adds no pause and no extra full gate. A finding that changes what ships is the
scope-invalidating stop under
_Continuous execution_, not a fix. Log the brief's inputs (base SHA, task list
path, what was withheld) and every finding with its outcome in the findings
log.

**Who reads:** the same rule holds for Claude, Codex and Pi. Claude starts a
new subagent from the brief alone; a fork inherits the conversation and is not
fresh. Memory the harness loads into every agent still reaches the reader, so
write nothing about the branch's work there before the read. A harness without
such a subagent runs the read as a separate fresh pass: a new non-interactive
run of its own CLI given only the brief, such as `codex exec --sandbox
read-only`, or `pi -p --no-session --tools read,bash` told to edit nothing (Pi
does not enforce that, and the PR body says so). The PR body says which ran.
Re-reading the diff in the builder's own context is not a second read, whatever
it finds.

**When no reader is available:** the subagent or separate run is refused or
fails. Report the second read as NOT RUN, with the reason, in the findings log,
the PR body and the final report, and never present the PR as read. The PR
still opens, with the gap stated; the builder writes the `Real files:` line
itself and marks it as its own. A spending or runtime limit is different: it is
the early stop under _Continuous execution_, so stop before `wt pr` and report
the read NOT RUN and the PR not opened. Never start the reader some other way
to get past a limit.

## PR body and manual test guide

The person checks a PR by starting the branch on their own Mac and clicking
through it, not by reading the diff, so the PR body tells them what to click.
Write it and the manual test guide after the second read and its fixes, so both
describe the code that exists.

The PR body draft is `tasks/pr-body-<feature>.md`. It opens with three
sections, in this order, under these exact headings, because tools find them by
name:

1. `## Second read`: how the read ran, or NOT RUN and why; the count of
   findings; each finding with its outcome, fixed (and its test, if any) or open
   with the reason; and the `Real files:` line (_Second read_).
2. `## Start`: a first line of exactly `Empty` or `On Boarded`, then at most one
   sentence on why. `Empty` is the branch's default start. On Boarded means
   onboarding done, assistant hired, default model set and HQ built. Choose
   `Empty` unless the steps need those, and always for a change to onboarding
   or hiring itself, whose Try list then says how to reach the step it
   changed. `CLAUDE.md` says how to start a branch either way.
3. `## Try on this Mac`: four or five numbered steps on the person's own Mac,
   most important first, each with what they should see. Name real things to
   use ("a folder with at least two Logic projects"), never fixture names, and
   make one step an awkward case. When the `Real files:` line names a move,
   delete or overwrite, the step that causes it says to use a copy. A change
   with nothing to click gets the command to run or the file to open instead.
   After the steps, name the states that cannot be reached by hand and the
   automated journey or test that covers each.

After those three come what changed and why, the checks run with their real
counts (NOT RUN where so), the gate's scope and result, deviations from the
task list, and limitations. The sandbox demo and its evidence are the builder's
own check: report them in that part of the body, never in the Try list.

The manual test guide keeps its name and place, `tasks/test-guide-<feature>.md`,
and holds the `## Start` and `## Try on this Mac` sections, word for word as in
the PR body.

## Permission sweep

Before the PR gate:

1. Recall commands that repeatedly triggered permission prompts.
2. Move reusable compound shell into a checked-in script.
3. Prefer existing entry points such as `wt demo` and `scripts/e2e.sh`.
4. Propose an allowlist entry only for a new stable entry point—never for a PID,
   line number, temporary path, or session-specific command.
5. Report the result, including a clean sweep.

## Commits, PRs, and epics

The default is one feature, one branch, and one PR targeting `dev`.

- Commit once per completed parent group, not once per sub-task. The owner
  writes each conventional message from what the group delivered.
- Once the PR readiness gate below passes, open the PR with `wt pr` without
  asking. CI then runs while a person reviews the open PR.
- The merge is the human gate. Never enable auto-merge, run `gh pr merge`, run
  `devops.sh merge`, or push to `dev`. A person reviews the PR and merges it with
  `./scripts/devops.sh merge <N>` (picker key `m`): it squash-merges a feature
  head, refuses anything that is not fully green, and runs `wt done` for the
  PR's worktree afterwards. The action refuses to run in an agent shell.
  Changes requested on the PR are further commits on the same branch.
- The one exception is a map marked to land on its own epic (_Part 3: PR map_):
  `wt pr` itself arms auto-merge on a PR into that epic, `wt map go` arms it on
  the PR that takes `dev` into the epic, and GitHub merges each once its required
  checks pass. Nothing arms auto-merge on a PR into `dev`, and a builder never
  arms, merges or reruns anything itself.

For work too large for one reviewable PR, and that must land together, default to
one long-lived `epic/<name>` branch with one final `epic → dev` PR. Merge
`origin/dev` into the epic at group boundaries; never rebase a shared epic.
Optional sub-PRs may target the epic for isolated review. A PR map can land on
its own epic too (_Part 3: PR map_). There `wt map go` takes `dev` in through a
PR, and nobody merges or pushes into that epic directly.

Split directly into serialized PRs to `dev` only when every slice is:

1. Independently shippable and verifiable: `dev` is sound after each merge, even
   if the next slice never lands
2. Started only after every slice it needs has merged, from a `dev` that holds
   them, and never built on an unmerged PR
3. File-disjoint from the slices built beside it: slices that do real work in the
   same file go one after the other

A PR map records such a chain (_Part 3: PR map_).

## Model recommendations

Chips and the launch line use Claude Code's model aliases. An alias follows its
tier's current model, so a task list does not go stale when versions change.
Choose by risk and uncertainty, not line count:

- `haiku`: mechanical changes with a complete pattern
- `sonnet`: work that follows a pattern already in the code, such as UI
  polish, copy, documentation, and mechanical refactors
- `opus`: permissions or authorization, data writes or migrations,
  concurrency, a cross-repository contract, or a `Settle first` unknown; also
  the choice when unsure
- `fable`: an unresolved architectural or cross-cutting decision

### The builder model

Every task list names the model its builder session launches on, in its
`Implementation model` line. The planner chooses it so that nobody has to at
launch: `wt start` and a remote Start use that line, `--model` overrides it for
one run, and the `[primary] model` in `.herdr/devflow.toml` applies only when a
task list names none or the work is ad-hoc (`wt new`).

The builder model is the strongest chip among the implementation groups, capped
at `opus`: `opus` when any group carries an `opus` or `fable` chip, otherwise
`sonnet`. Name `fable` only when most groups carry a `fable` chip. For a
`codex` or `pi` builder, write that integration's own model id.

The session stays on that model for the whole feature. A chip is advice to the
owner, not a launch setting: a chip above the builder's model means a consult
on that model for the group's hotspot (see _Execution topology and
delegation_), never a stronger session for the whole group.

A task list that states outcomes leaves the step decisions to the owner. Send
the decision-bearing ones to a consult on a stronger model. Do not compensate
by writing steps into the task list.

A separate agent on the same model is usually more expensive than staying in the
owner's context because it must rebuild that context. Use separate contexts for
isolation or durable independent work, and subagents for narrow outputs. Budget
the strongest models around unresolved decisions rather than whole parent
groups whenever possible.

## Continuous execution

There are exactly two planned pauses:

1. After the task list is presented, waiting for `Go`
2. After the PR is open, waiting for a person to review and merge it

A PR planned in _Map planning mode_ has only the second: its `Go` came with the
map.

In plan-and-deliver mode, create the worktree and then follow the same execution
loop as implementation mode:

1. Select the next authorized, unblocked group from the full scope and decide
   its steps from the code as it stands. A next-item preview is a navigation
   hint, not the assignment's completion boundary.
2. Implement with focused tests, run checks at the _Validation cadence_ above,
   record evidence, and update completed checkboxes.
3. At group boundaries, complete the group's validation checkpoint, self-verify
   the changed-path demo when applicable, commit, tick the group, and add its
   findings entry.
4. Continue immediately to the next runnable task. Milestones, passing tests,
   demos, commits, and progress summaries are checkpoints, not stop conditions.
   Send progress as non-terminal updates; do not end with “next: X,” “not yet
   PR-ready,” or a request to say “continue” while runnable work remains.
5. When context needs compaction or the session is resumed, use the task list
   and findings log to recover scope, evidence, blockers, and the next action.
   A context checkpoint is not a new human approval gate.

The builder owns the steps, not the scope. Record a decision the task list left
open in the findings log and carry on. When a boundary proves wrong or a
discovery changes what ships, record it and report it in the PR body if the
remaining scope still stands. If it does not, that is the scope-invalidating
stop below, not a decision to make silently.

A blocked task is not automatically a blocked feature. Record the exact blocked
task IDs, evidence, and missing decision/credential/authorization; continue only
explicitly independent, authorized work. Do not bypass dependency ordering or
mark blocked tasks complete to advance the checklist. Stop for the blocker only
when no such runnable work remains, or uncertainty invalidates the remaining
scope. Report what the user must supply and what remains unfinished.

Other early stops are user cancellation, an unapproved destructive or
outward-facing action with no independent work left, provider unavailability,
an explicit runtime/budget limit, or repeated failure with no new approach.
Never override cancellation, authorization, or a spending limit to keep running.
Do not invent a per-group stopping point or treat a normal model response ending
as proof that the assigned work is finished.

In planning-only mode, saving the approved task list ends the session's assigned
work. In map planning mode, the save that removes the marker ends it, or the
`Stopped: ` line; a draft does not. Do not cross the worktree boundary.

### PR readiness gate

Before opening the PR, verify all of the following:

- Required implementation and acceptance work is complete; no required dependency
  or acceptance check is silently skipped. Report NOT RUN checks as unresolved,
  not as evidence of readiness.
- Required tests and demos passed for the committed changes. The worktree
  is clean. Leave the pre-push gate pending in the evidence until it runs.
- The second read ran on the committed branch and each finding is fixed or
  listed open with its reason, or the read is reported NOT RUN with the reason
  (_Second read_). Any later commit other than its fixes is named as unread. A
  NOT RUN read is unresolved, never evidence that the PR was read.
- Required milestone commits, the permission sweep, manual test guide, and PR body
  are complete, the body's three sections filled in, with real evidence paths
  and any limitations recorded.

Then open the PR with `wt pr`. Its target `make ci-local` is the one required local validation.
Do not run a duplicate gate beforehand. A missing, failed, interrupted or stale
check blocks the push. Fix the cause and run `wt pr` again. Never use
`--skip-checks`. Record the actual scope and result in the findings and PR
body after the gate succeeds. `wt pr` opens the PR with a body filled from the
commits; replace it with the draft (`gh pr edit <N> --body-file
tasks/pr-body-<feature>.md`) so the three sections reach the PR. Carry over
every `Closes #N`, `Fixes #N` or `Resolves #N` line the filled body had:
`wt done` closes Issues from those lines. End with a
readiness summary and PR URL; when the second read was NOT RUN, the summary
says so.
The merge and post-merge cleanup items stay unchecked: a
person reviews the PR on GitHub and squash-merges it (`devops.sh merge` does so
for a feature head), and `wt done` runs only after that. Opening the PR
authorizes nothing else: no auto-merge beyond what `wt pr` and `wt map go` arm
themselves on PRs into a marked map's epic, no companion publication, installation,
release/pin changes, or cleanup. Follow the separate approval and lifecycle
rules for those actions.

These are agent instructions, not a runtime supervisor. An optional harness guard
must be explicitly armed for the authorized session/worktree/scope, preserve these
stop conditions, and bound retries/no-progress/spending. Never auto-continue solely
because a checklist contains unchecked merge, release, or cleanup items.

## Ori bindings

- Planning artifacts: `ori-agent-dev/tasks/`
- PR map: `ori-agent-dev/tasks/map-<name>.md`; where it stands: `wt map [name]`;
  a person plans and starts its free PRs with `wt map go <name>`, which
  `wt done` offers after a PR of a map merges
- Issue-derived identity: `<issue-number>-<slug>`
- Planned worktree: `wt start <feature>`
- Ad-hoc worktree: `wt new <name>`
- Isolated demo: `wt demo [port]`
- PR: `wt pr [feature]`, targeting `dev`, or the epic of a map that lands on its
  own branch
- Cleanup after merge: `wt done <feature>`
- Epic CI: `.github/workflows/ci.yml` accepts `epic/**` as a PR base
- Findings log: `tasks/findings-<feature>.md`; evidence: `tasks/evidence-<feature>/`
- Archive after merge: `tasks/archive/` (planning markdown only, labelled `(done #N)`)
- Claude lanes: the user-level `demo-verifier` and `task-scribe` agents (not
  tracked here) plus the built-in `Explore` agent; the second read is a new
  subagent, never a fork. Codex and Pi run the lanes inline or through Herdr's
  tester and reviewer roles, and the second read as a separate run of their
  CLI (_Second read_).
