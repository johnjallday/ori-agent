# Writing a PRD

Part of the [task-planning skill](../SKILL.md), which says when to read this file.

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
