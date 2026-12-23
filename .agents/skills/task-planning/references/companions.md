# Work in companion repositories

Part of the [task-planning skill](../SKILL.md), which says when to read this file.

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
