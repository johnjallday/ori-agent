# Verify file organization and legacy management

Use an isolated demo, never a personal folder. Start from a fresh split profile for each browser spec. Pass the demo URL as `PLAYWRIGHT_BASE_URL` and the sandbox path as `ORI_FILING_SANDBOX` for `tests/filing-in-current-workspace.spec.ts` or `ORI_FILING_EXPANSION_SANDBOX` for `tests/filing-expansion.spec.ts`. Run each with `npx playwright test <spec> --project=chromium`.

- Ask the personal assistant to organize incoming files. Expect directions, not an install offer, model call, scan or change to notes, tickets or agents.
- Inspect HQ and progression. No purchase appears. Old purchase requests return 410, including replay. `TestRetiredFilingRefusesReplaysWithoutResourcesOrCraft` also checks the real balance, catalog and grants.
- Use a second disposable profile that already has an approved folder, monitoring and a saved review from an older build. Record its files, agents, unrelated tickets and Craft. Stop that server before starting this build on the same sandbox. Check [management](../file-curator-guidance.md), stop monitoring and remove the installation. Restart and confirm the entry stays gone, installation is refused and the recorded items are unchanged. Do not approve file operations during this check.
