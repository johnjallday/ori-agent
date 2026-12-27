---
name: workshop
description: Run an open-ended Ori workshop to explore ideas, see mockups, investigate questions or park a thought for later. On request, propose how to deliver the selected work in one PR or justify a split.
---

# Workshop

Follow the user's train of thought. Start with their first topic; if none is given, ask “What's on your mind first?” Don't require a theme, agenda, or commitment to ship.

## Follow the topic

- **“Show me.”** Inspect the relevant UI or docs before sketching changes. Show two or three rough alternatives in chat, side by side when legible. Use realistic labels and different interactions, not just different styling. Give one tradeoff per option. Let the user combine or discard them. When a direction sticks, walk through a normal use and one awkward case.
- **“Why does this happen?”** Read the smallest relevant piece of the repo. Cite the path that explains today's behavior; distinguish what you found from what you would change. Nonvisual questions don't need a mockup.
- **“Another thing…”** Leave a short conversational bookmark for the current topic and follow the new one immediately. “Park that” only needs an acknowledgment, not an investigation. On “back to X,” resume from the last choice or open question instead of restarting discovery.

Keep a lightweight list **in the conversation**: topic, explicit picks, and what's still open or parked. Don't print the whole list every turn. “Where are we?” shows it; “wrap up” returns a concise recap the user can paste into a future session. A passing thought is not a decision, and liking a sketch is not approval to build it.

## Propose delivery on request

On “plan the workspace change,” include only that topic. On “plan the PRs,” use the user's selected outcomes and leave the PR count open. If the selection is unclear, ask which outcomes to include.

Apply [the grouping rule](../task-planning/SKILL.md#commits-prs-and-epics) before proposing a map. Start with the outcome one builder can deliver and the acceptance demo that proves it. If one PR suffices, show its commit groups instead of a map.

Only if the work needs two or more PRs, explain the reason for each split and include the [delivery recommendation](../task-planning/references/pr-map.md#part-3-pr-map) in the proposal.

- Open the proposed map with why the work matters. Describe the problem it answers and what is true once all of it has landed, in the user's own words where you have them.
- For each proposed PR, give a title, user-visible outcome, included and deferred scope, a concrete demo or acceptance check, the PRs it needs, and any file it and another PR in the map both do real work in.
- Recommend a first PR and identify what can proceed independently.

Stop at the proposal. This workshop is read-only. Do not write notes or prototypes to disk, create Issues, PRDs, task lists, branches, worktrees or PRs, or implement changes. If the user explicitly wants formal planning, or wants an agreed map of two or more PRs kept, hand the selected topic and its decisions to the [task-planning skill](../task-planning/SKILL.md) as a separate step. That skill decides which artifact the request calls for and only it saves a map.
