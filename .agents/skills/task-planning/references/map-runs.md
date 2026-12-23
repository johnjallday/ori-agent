# Work a PR map's commands hand out

Part of the [task-planning skill](../SKILL.md), which says when to read this file.

## Map planning mode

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

## Map catch-up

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

## Map checks failed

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
