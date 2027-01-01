---
name: task-planning
description: Create Ori PRDs and implementation task lists, save an agreed multi-PR map, or execute an approved checklist through its pull-request gate. Use when asked for a PRD, specification, task breakdown, implementation plan, or a saved PR map, or when continuing a tasks-*.md checklist.
---

# Task Planning

This is the canonical planning protocol for every agent harness used in this
repository. Do not copy these rules into `AGENTS.md`, bootstrap prompts, or
starter checklists; those surfaces should link here and carry only run-specific
state.

For new work, [try one reviewable PR first](#commits-prs-and-epics). Choose
the lightest handoff the person needs. PRDs, task lists and PR maps are all
opt-in.

- For agreed work that needs no written plan, use `wt new` once authorized to
  implement.
- A **PRD** is useful when the team does not yet know exactly what to build. Its
  most valuable output is the clarification round.
- A **task list** gives one builder the whole feature, including related
  capabilities, boundaries and the acceptance demo. One `wt start` hands off
  the approved list.
- Reserve a **PR map** for agreed work that needs several PRs and whose
  coordination must outlive the conversation.

Implementation always happens in its own worktree, never in the shared
`ori-agent-dev` planning worktree.

## Which files to read

This file is what every mode and every builder needs. The rest is in
`references/`, beside it. Read the files your work calls for, each one in full,
and leave the others closed:

| You are | Read | It holds |
| --- | --- | --- |
| writing a PRD | [prd.md](references/prd.md) | _Part 1: PRD_ |
| writing a task list | [task-list.md](references/task-list.md) | _Part 2: Task list_, _When to add sub-tasks_, _Model recommendations_ |
| writing a task list, building with a companion repository, or building from a plan that has no companion assessment | [companions.md](references/companions.md) | _Companion dependency assessment_, _Cross-repository contract_ |
| proposing or saving a PR map | [pr-map.md](references/pr-map.md) | _Part 3: PR map_ |
| sent here by `wt map go` or `wt done` | [map-runs.md](references/map-runs.md) | _Map planning mode_, _Map catch-up_, _Map checks failed_ |
| finishing a branch for its PR, or writing its test guide or PR body | [delivery.md](references/delivery.md) | _Second read_, _PR body and manual test guide_, _Permission sweep_ |

A section named in _italics_ is in this file unless the table places it in
another.

## Prototype references

When a prototype guides the work, keep its entry page and assets together in
`tasks/prototypes/<name>/` in dev. Link the reviewed screen directly from the
task list or PRD, for example `[Reviewed prototype](prototypes/library/later.html)`.
Include the link in a map child's task list when its design comes from the map.

`wt start` copies the referenced folder into the feature's ignored `tasks/prototypes/`
and leaves the original in dev for reuse. Open the local copy during preflight.
If the reference is missing, report it before relying on it. The plan determines
scope, and the prototype does not replace the acceptance demo.

## Operating modes

Determine the mode from the instruction that invoked this skill.

### Planning-only mode

`wt plan --issue <N>` launches this mode. Read the Issue snapshot named by the
bootstrap prompt and write the requested planning artifacts in
`ori-agent-dev/tasks/`. Never implement, create a branch, create a worktree, or
run `wt start`. Stop after the approved task list is saved; a person or a
separate handoff action starts implementation.

### Map planning mode

`wt map go <name>` launches this mode for one PR of a saved PR map. Before
anything else, read _Map planning mode_ in
[references/map-runs.md](references/map-runs.md) in full, then
[references/task-list.md](references/task-list.md) and
[references/companions.md](references/companions.md). Follow them: nobody is
there to answer, and the file you save starts a builder by itself.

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

A prompt that names this heading means another PR of your map merged over a file
you share. Before anything else, read _Map catch-up_ in
[references/map-runs.md](references/map-runs.md) in full, and follow it.

### Map checks failed

A prompt that names this heading means a required check failed on your open PR
into the map's epic. Before anything else, read _Map checks failed_ in
[references/map-runs.md](references/map-runs.md) in full, and follow it.

## Implementation dependency preflight

Before initial implementation and on continuation:

1. Read the full planning artifacts before acting on the next unchecked item:
   every group's boundaries, the acceptance demo, and `Dependencies and
   ownership`, plus any `Companion Dependencies`, `Cross-Repository Contract`,
   or older `Execution Topology` section. The handoff's next-item preview shows
   only a group's title; it is not the complete scope.
2. Revalidate relevant source identity, revisions, ownership, and preparation
   from the current worktree. For older plans without an assessment, perform a
   bounded read-only assessment (_Companion dependency assessment_ in
   [references/companions.md](references/companions.md)) and record the result in the active checklist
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

- Use independently demoable vertical slices as commit groups within the PR.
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

1. Keep the same builder through implementation, integration and delivery.
   Choose the model for the whole feature. The builder owns all its groups
   and integrates any specialist findings.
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
  less than a second context. The shape of the test guide and PR body is in
  [references/delivery.md](references/delivery.md), under _PR body and manual
  test guide_: whoever writes the PR body reads that section first.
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
- For new standalone features with multiple implementation groups, note the
  implementation start time in UTC once, preserving it on resume. At PR opening
  append the UTC time, the count of human interventions needed to unblock or
  redirect the work after it started, and the count of second-read findings
  before fixes (`NOT RUN` if unavailable). Use `unknown` for missing observations.
  This measures elapsed time through the gate and adds no approval or CI step.

## Commits, PRs, and epics

The default is one feature, one branch, and one PR targeting `dev`.

When proposing new work, explain the grouping before work starts. Start with
one builder and one acceptance demo. Describe what the person can do from
start to finish. Keep one reviewable outcome in one PR with separate commits
for its groups. A second screen, code layer, test suite, Issue or model
context limit alone does not justify another PR.

Before proposing a split, ask what a person could decide, verify or ship
separately that a milestone demo cannot cover.

- Keep dependent changes to the same files together by default. If the only
  reason to wait for a merge is to start the next group, use a commit.
- Split for independent review, rollout or rollback, or when the combined
  diff is too large to review safely. Name the specific risk or decision at
  each boundary. A shared theme alone isn't a reason to join.
- Prefer parallel work across independent features. Within one feature,
  check dependencies and shared files before claiming a scheduling benefit.

For example, previewing a list, resolving duplicates and saving the imported
items can be three commits in one PR. Reopen the list after a restart to
prove the import worked. A browser extension that reads the current tab
needs a separate access review and can ship later.

This is a proposal rule, not permission to change approved maps, Issue
identities or existing branches. Keep every member number in an approved Issue
bundle. Don't regroup work during a map run or add an approval step.

- Commit once per completed parent group, not once per sub-task. The owner
  writes each conventional message from what the group delivered.
- Once the PR readiness gate below passes, open the PR with `wt pr` without
  asking. CI then runs while a person reviews the open PR.
- The merge is the human gate. Never enable auto-merge, run `gh pr merge`, or
  push to `dev`. A person reviews the PR, merges it on GitHub with a merge
  commit once its checks are green, and then runs `wt done`. Every commit on the
  branch stays in `dev`'s history, so write each one to be kept. Changes
  requested on the PR are further commits on the same branch.
- The one exception is a map marked to land on its own epic (_Part 3: PR map_):
  `wt pr` itself arms auto-merge on a PR into that epic, `wt map go` arms it on
  the PR that takes `dev` into the epic, and GitHub merges each once its required
  checks pass. Nothing arms auto-merge on a PR into `dev`, and a builder never
  arms, merges or reruns anything itself.

For work too large for one reviewable PR, and that must land together, default to
one long-lived `epic/<name>` branch with one final `epic → dev` PR. For a
manually managed epic, merge `origin/dev` at group boundaries; never rebase a
shared epic.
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

## Continuous execution

There are exactly two planned pauses:

1. After the task list is presented, waiting for `Go`
2. After the PR is open, waiting for a person to review and merge it

A PR planned in _Map planning mode_ has only the second: its `Go` came with the
map. Agreed ad-hoc work with no task list also skips the first pause.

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
  Read [references/delivery.md](references/delivery.md) before starting this group.
- **After the PR is open:** the merge and `wt done <feature>` belong to a
  person. Their group stays unchecked.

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
person reviews the PR on GitHub and merges it with a merge commit, and `wt done`
runs only after that. Opening the PR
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
