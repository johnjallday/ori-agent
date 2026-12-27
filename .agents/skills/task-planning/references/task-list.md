# Writing a task list

Part of the [task-planning skill](../SKILL.md), which says when to read this file.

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
   (_Companion dependency assessment_), including whether local plugins need
   changes. For new proposals, apply the [grouping rule](../SKILL.md#commits-prs-and-epics).
   Keep the whole journey in one task list with one acceptance demo. Explain
   how the groups build toward it when presenting the list. Keep an approved
   map's PR boundaries.
3. Write the task list in the shape below: the scope and non-goals, the parent
   groups, the acceptance demo, and dependencies and ownership. Choose groups
   for useful checkpoints. A group count is never a reason to split the PR.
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
- [ ] 4.0 Merge: open PR → a person reviews it and merges it to `dev` with a merge commit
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
