# Delivering a branch

Part of the [task-planning skill](../SKILL.md), which says when to read this file.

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

A PR of a map that lands on its own branch has its three sections read a second
time: `wt map` repeats them in the map's final PR. A person follows them there
on the epic's branch, later, with the other PRs' steps beside them. So write
them to stand alone. Name the screen, the command or the file in the
repository, never "this worktree", a file that only the feature's worktree
holds, or "as above". Keep each heading at the start of its own line and
outside a code block, and put no heading of that level or above inside a
section: the section ends there. Begin what follows the three with a `## `
heading of its own, or the final PR repeats it as steps. A section the
description lacks is missing from the final PR, and nothing is refused.

`wt map` does not pass those words on as Markdown: it sets them again itself,
so that a slip in one PR's steps cannot hide the PRs after it. Write the three
with paragraphs, numbered or bulleted lists, bold, code and links, which come
out as you wrote them. A table, a picture or a tag is shown as it was typed.
Keep each section under 8000 characters: a longer one is pointed at, not
repeated.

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
