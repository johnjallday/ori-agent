# Test the workspace rules review

Start an isolated server from the branch with `wt demo`. In **Settings**, choose a system model that supports an isolated, tool-free turn (tested with the Claude API). Give the workspace a Manager with a working model for goal runs. No plugin or additional autonomy permission is needed.

## Review in Memory

1. Open a workspace → **Agent memory**. Add two rules: “Put release exports in Deliveries-v1” and “Check every export against the signed manifest.” Add a **decision** that v1 is retired and exports now go in v2. Add ordinary facts about obsolete deliveries until the budget meter says some entries aren't shown.
2. Press **Review rules**. While the request is in flight it says *Reviewing rules…*. Under **Suggested**, expect at most three new proposals, each with evidence. The kinds depend on the model; an empty result is valid. `MEMORY.md` and the approved rule count must not change.
3. Accept a change and a tidy. Only the displayed rule should change and only the listed ordinary entries should disappear. Accepting an **add** at 20 approved rules must refuse without consuming the proposal. Earlier draft suggestions still support Edit before Accept.
4. For a pending rule change or removal, edit that rule in a second tab. The old page's Accept should be refused. On reload the proposal says it no longer applies and offers only **Dismiss**.

![A stale rule change can only be dismissed](workspace-rules-review/stale-narrow.webp)

With no usable system model, **Review rules** should explain why nothing happened. A second press from another tab during a review must not start another turn. Pending proposals aren't tickets, notifications, or instructions for a later run.

## Review on a goal run

Use an over-budget workspace which has **not** just run a manual review. Set a goal and cadence. The first/baseline run can draft rules but never reviews them. Let the next scheduled goal run finish. Open **Goal Settings → Run history**: a completed review shows a count, including zero. The proposals themselves appear only under **Suggested** in Memory.

![A scheduled review in goal history between two runs without reviews](workspace-rules-review/goal-history.webp)

- Start another goal run the same day. It should not review. **Review rules** in Memory should still work.
- Try a workspace with all memory in budget, no new folder look and no repeated owner correction. Elapsed time alone must not start a review. Use separate disposable fixtures for month-old states, not the system clock or real workspace data.
- An over-budget project linked to a Home should skip an automatic review but allow a manual one. The Home's three-project reflection and its learning queue remain separate. No rules are inherited and the memory budget is unchanged.
